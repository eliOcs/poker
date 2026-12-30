"""Tests for distilling a blueprint, or several specialists, into an RNaD Transformer."""

from dataclasses import astuple, replace
from pathlib import Path
from typing import override

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.features import NLHE_FEATURE_DIM, SCALAR_OFFSET, encode_states_batch
from deepcfr.games.abstraction import ACT_CHECK_CALL, ACT_FOLD, ACT_RAISE_POT, NUM_ACTIONS
from deepcfr.games.nlhe6max import apply_abstract_action
from deepcfr.games.nlhe6max_state import CallRecord, FoldRecord, NLHEState, RaiseRecord
from deepcfr.games.tables import deal_tables, sample_tables
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import DeepCFRPolicy, save_checkpoint
from deepcfr.rnad import (
    ActionSequenceTransformer,
    NLHERNaDConfig,
    RNaDDistillConfig,
    Specialist,
    collate_sequences,
    distill_blueprint_to_rnad,
    distill_specialists_to_rnad,
    encode_action_sequences_batch,
    load_rnad_checkpoint,
    masked_log_softmax,
    reconstruct_nlhe_features,
    train_rnad_nlhe,
)
from deepcfr.rnad.distill import is_copied

CPU = torch.device("cpu")
TINY = RNaDDistillConfig(rounds=2, hands_per_round=32, d_model=32, nhead=4, num_layers=1)


def _blueprint_net(preferred: int) -> NLHEDeepCFRNet:
    net = NLHEDeepCFRNet(NLHE_FEATURE_DIM, NUM_ACTIONS, 16, card_embed_dim=4, num_blocks=1)
    with torch.no_grad():
        net.head.bias[preferred] = 60.0
    return net


CALLER = DeepCFRPolicy(_blueprint_net(ACT_CHECK_CALL))


class _PotUnlessFacingABet(NLHEDeepCFRNet):
    @override
    def forward(self, x: torch.Tensor) -> torch.Tensor:
        logits = torch.zeros(len(x), NUM_ACTIONS)
        logits[:, ACT_CHECK_CALL] = 5.0
        facing_bet = x[:, SCALAR_OFFSET + 10]
        logits[:, ACT_RAISE_POT] = 10.0 * (1.0 - facing_bet)
        return logits


def _random_playouts(num_players: int, hands: int, action_weights: list[float]) -> list[NLHEState]:
    rng = np.random.default_rng(num_players)
    players = (num_players, num_players)
    tables = sample_tables(rng, hands, players=players, stack_range_bb=(20.0, 200.0))
    live = list(deal_tables(rng, tables))
    seen: list[NLHEState] = []
    while live := [st for st in live if not st.is_terminal]:
        seen += [st.clone() for st in live]
        for st in live:
            legal = st.legal_actions()
            action = (np.array(legal.mask()) * rng.random(NUM_ACTIONS) * action_weights).argmax()
            apply_abstract_action(st, action, legal, in_place=True)
    return seen


def test_reconstructed_features_match_the_deep_cfr_encoder() -> None:
    weights = [0.4, 1.0, 0.7, 0.3, 0.3, 0.3, 0.3, 0.3]
    states = [st for n in range(2, 7) for st in _random_playouts(n, 60, weights)]
    recent = [rec.action for st in states for rec in st.history[-16:]]
    raises = [(act.is_all_in, act.pot_ratio > 4) for act in recent if isinstance(act, RaiseRecord)]
    assert {st.street for st in states} == {0, 1, 2, 3}
    assert max(len(st.history) for st in states) > 16
    assert {type(act) for act in recent} == {FoldRecord, CallRecord, RaiseRecord}
    assert set(raises) >= {(False, False), (True, False), (True, True)}
    legals = [st.legal_actions() for st in states]
    sequences = collate_sequences(encode_action_sequences_batch(states, legals), CPU)
    actual = reconstruct_nlhe_features(*sequences).numpy()
    np.testing.assert_allclose(actual, encode_states_batch(states, legals), rtol=0.0, atol=1e-6)


def test_distillation_learns_the_teachers_state_dependent_policy() -> None:
    teacher = DeepCFRPolicy(_PotUnlessFacingABet(NLHE_FEATURE_DIM, NUM_ACTIONS, 16))
    result = distill_blueprint_to_rnad(teacher, replace(TINY, rounds=60, lr=1e-2))
    assert result.history[-1].kl_loss < 0.5 * result.history[0].kl_loss
    states = _random_playouts(6, 40, [0.0, 1.0, 0.0, 0.0, 0.0, 0.5, 0.0, 0.0])
    legals = [st.legal_actions() for st in states]
    wanted = teacher.predict_batch(states).argmax(axis=1)
    batch = collate_sequences(encode_action_sequences_batch(states, legals), CPU)
    logits = result.net(*batch)[0].masked_fill(~torch.tensor([lg.mask() for lg in legals]), -1e9)
    agrees = logits.argmax(dim=1).numpy() == wanted
    for action in (ACT_CHECK_CALL, ACT_RAISE_POT):
        assert agrees[wanted == action].mean() > 0.9


# Heads-up, the folding SB loses 0.5 BB in its only decision; a checked-down limped pot wins or
# loses 1 BB at every decision. Values start at 0 and returns are scaled down by 50 BB.
@pytest.mark.parametrize(
    ("action", "value_loss"),
    [(ACT_FOLD, 0.5 * (0.5 / 50.0) ** 2), (ACT_CHECK_CALL, 0.5 * (1.0 / 50.0) ** 2)],
)
def test_every_decision_learns_its_hands_final_result(action: int, value_loss: float) -> None:
    heads_up = replace(TINY, rounds=1, hands_per_round=400, max_players=2)
    result = distill_blueprint_to_rnad(DeepCFRPolicy(_blueprint_net(action)), heads_up)
    assert result.history[0].value_loss == pytest.approx(value_loss, rel=0.08)  # Some pots split.


class _CallThenFoldToBetsAfterTheFlop(NLHEDeepCFRNet):
    @override
    def forward(self, x: torch.Tensor) -> torch.Tensor:
        facing_bet, flop_dealt = x[:, SCALAR_OFFSET + 10], x[:, 2] < 52
        logits = torch.zeros(len(x), NUM_ACTIONS)
        logits[:, ACT_CHECK_CALL] = 60.0
        logits[:, ACT_FOLD] = 120.0 * facing_bet * flop_dealt
        return logits


def test_odd_seats_show_the_copy_how_the_teacher_answers_bets_it_never_makes() -> None:
    teacher = DeepCFRPolicy(_CallThenFoldToBetsAfterTheFlop(NLHE_FEATURE_DIM, NUM_ACTIONS, 16))
    states = _random_playouts(2, 80, [0.0, 0.5, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0])
    facing_bet = teacher.predict_batch(states).argmax(axis=1) == ACT_FOLD
    states = [st for st, faces in zip(states, facing_bet, strict=True) if faces]
    legals = [st.legal_actions() for st in states]
    batch = collate_sequences(encode_action_sequences_batch(states, legals), CPU)
    legal_mask = torch.tensor([lg.mask() for lg in legals])
    heads_up = replace(TINY, rounds=60, hands_per_round=64, lr=1e-2, max_players=2)
    without, with_odd_seats = (
        masked_log_softmax(
            distill_blueprint_to_rnad(teacher, replace(heads_up, odd_seat_share=share)).net(*batch)[
                0
            ],
            legal_mask,
        ).exp()[:, ACT_FOLD]
        for share in (0.0, 1.0)
    )
    assert without.mean() < 0.5 < 0.9 < with_odd_seats.mean()


class _CallThenBetPotAfterTheFlop(NLHEDeepCFRNet):
    @override
    def forward(self, x: torch.Tensor) -> torch.Tensor:
        flop_dealt = x[:, 2] < 52
        logits = torch.zeros(len(x), NUM_ACTIONS)
        logits[:, ACT_CHECK_CALL] = 60.0
        logits[:, ACT_RAISE_POT] = 120.0 * flop_dealt
        return logits


def test_a_preflop_only_copy_never_learns_how_the_teacher_plays_the_flop() -> None:
    teacher = DeepCFRPolicy(_CallThenBetPotAfterTheFlop(NLHE_FEATURE_DIM, NUM_ACTIONS, 16))
    states = _random_playouts(2, 40, np.eye(NUM_ACTIONS)[ACT_CHECK_CALL].tolist())
    legals = [st.legal_actions() for st in states]
    batch = collate_sequences(encode_action_sequences_batch(states, legals), CPU)
    legal_mask = torch.tensor([lg.mask() for lg in legals])
    dealt = torch.tensor([st.street > 0 for st in states])
    can_bet_pot = dealt & legal_mask[:, ACT_RAISE_POT]
    heads_up = replace(TINY, rounds=60, hands_per_round=64, lr=1e-2, max_players=2)
    whole_hands, preflop = (
        masked_log_softmax(
            distill_blueprint_to_rnad(teacher, replace(heads_up, only=only)).net(*batch)[0],
            legal_mask,
        ).exp()
        for only in (None, "preflop")
    )
    assert preflop[~dealt, ACT_CHECK_CALL].mean() > 0.9
    assert preflop[can_bet_pot, ACT_RAISE_POT].mean() < 0.5
    assert whole_hands[can_bet_pot, ACT_RAISE_POT].mean() > 0.9


def _players_left(state: NLHEState) -> int:
    folds = [rec for rec in state.history if isinstance(rec.action, FoldRecord)]
    return sum(stack > 0 for stack in state.initial_stacks) - len(folds)


def test_a_two_left_copy_learns_flops_and_turns_with_two_players_left() -> None:
    states = _random_playouts(3, 60, [0.15, 0.7] + [0.15 / (NUM_ACTIONS - 2)] * (NUM_ACTIONS - 2))
    legals = [st.legal_actions() for st in states]
    batch = collate_sequences(encode_action_sequences_batch(states, legals), CPU)
    wanted = [st.street in (1, 2) and _players_left(st) == 2 for st in states]
    assert 0 < sum(wanted) < len(wanted)
    assert is_copied("two-left", batch[1].numpy()).tolist() == wanted


def test_a_two_left_copy_learns_from_rounds_with_fewer_flops_than_steps() -> None:
    scarce = replace(TINY, rounds=3, hands_per_round=1, steps_per_round=8, only="two-left")
    losses = [rnd.kl_loss for rnd in distill_blueprint_to_rnad(CALLER, scarce).history]
    assert len(losses) == 3
    assert np.isfinite(losses).all()


def test_a_two_left_copy_refuses_tables_that_never_bet_after_the_flop() -> None:
    net = ActionSequenceTransformer(d_model=16, nhead=2, num_layers=1)
    all_in_blinds = Specialist(net, (2, 2), (1.0, 1.0), 0.0)
    with pytest.raises(ValueError, match="too few two-left decisions"):
        distill_specialists_to_rnad([all_in_blinds], replace(TINY, only="two-left"))


def _always(action: int) -> ActionSequenceTransformer:
    net = ActionSequenceTransformer(d_model=16, nhead=2, num_layers=1)
    with torch.no_grad():
        net.policy_head.bias[action] = 60.0
    return net.eval()


def test_a_copy_of_specialists_plays_like_each_at_its_own_tables() -> None:
    caller, raiser = _always(ACT_CHECK_CALL), _always(ACT_RAISE_POT)
    cash = Specialist(caller, (2, 3), (20.0, 100.0), 0.0)
    tournament = Specialist(raiser, (7, 8), (20.0, 100.0), 1.0)
    cfg = replace(TINY, rounds=60, hands_per_round=24, lr=1e-2, steps_per_round=2)
    copy = distill_specialists_to_rnad([cash, tournament], cfg).net
    for specialist, players, favorite in ((caller, 3, ACT_CHECK_CALL), (raiser, 8, ACT_RAISE_POT)):
        states = _random_playouts(players, 40, np.eye(NUM_ACTIONS)[favorite].tolist())
        legals = [st.legal_actions() for st in states]
        batch = collate_sequences(encode_action_sequences_batch(states, legals), CPU)
        legal_mask = torch.tensor([lg.mask() for lg in legals])
        can_play_it = legal_mask[:, favorite]
        copied, wanted = (
            masked_log_softmax(net(*batch)[0], legal_mask).exp()[can_play_it, favorite]
            for net in (copy, specialist)
        )
        assert wanted.min() > 0.99
        assert copied.mean() > 0.95


def test_more_steps_per_round_learn_more_from_the_same_number_of_hands() -> None:
    one, four = (
        distill_blueprint_to_rnad(CALLER, replace(TINY, rounds=4, lr=1e-2, steps_per_round=steps))
        for steps in (1, 4)
    )
    assert four.history[-1].kl_loss < 0.5 * one.history[-1].kl_loss


def test_cli_copies_specialists_into_one_checkpoint(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    start = NLHERNaDConfig(rounds=1, hands_per_round=8, d_model=16, nhead=2, num_layers=1)
    trained = train_rnad_nlhe(replace(start, out_dir=str(tmp_path / "cash")))
    cash = str(trained.checkpoint_path)
    raw = f"--specialist {cash} 2-4 3-200 0 --specialist {cash} 5-9 5-50.5 1"
    raw += " --rounds 2 --hands-per-round 9 --d-model 32 --nhead 4 --num-layers 1 --device cpu"
    cli_main(["rnad-distill", *raw.split(), "--out-dir", str(tmp_path / "one")])
    net = load_rnad_checkpoint(cash, CPU)
    wanted = distill_specialists_to_rnad(
        [Specialist(net, (2, 4), (3.0, 200.0), 0.0), Specialist(net, (5, 9), (5.0, 50.5), 1.0)],
        replace(TINY, hands_per_round=9),
    ).net.state_dict()
    copied = load_rnad_checkpoint(tmp_path / "one" / "rnad_nlhe.pt", CPU).state_dict()
    assert "round=  2" in capsys.readouterr().out
    assert all(torch.equal(copied[key], weight) for key, weight in wanted.items())


def test_micro_batches_take_the_same_steps_as_the_full_batch() -> None:
    micro, full = (
        distill_blueprint_to_rnad(CALLER, replace(TINY, micro_batch_size=size)).history[-1]
        for size in (7, 100_000)
    )
    assert astuple(micro) == pytest.approx(astuple(full), abs=1e-5)


def test_learning_rate_decays_to_min_lr_in_the_last_round() -> None:
    one, two = (
        distill_blueprint_to_rnad(CALLER, replace(TINY, rounds=n, min_lr=1e-12)).net.policy_head
        for n in (1, 2)
    )
    torch.testing.assert_close(one.weight, two.weight, rtol=0.0, atol=1e-9)


def test_cli_checkpoint_plays_like_the_student_and_starts_an_rnad_run(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    net, config, saved_to = CALLER.model, NLHETrainConfig(iterations=1), tmp_path / "blueprint.pt"
    save_checkpoint(saved_to, strategy_net=net, advantage_net=net, config=config, iteration=1)
    raw = "--rounds 2 --hands-per-round 32 --d-model 32 --nhead 4 --num-layers 1 --device cpu"
    raw += f" --blueprint {saved_to} --out-dir {tmp_path}"
    cli_main(["rnad-distill", *raw.split()])
    distilled = distill_blueprint_to_rnad(CALLER, TINY)
    assert capsys.readouterr().out == "".join(
        f"[RNaD Distill] round={st.round_idx:3d} | kl={st.kl_loss:.4f} | v_loss={st.value_loss:.4f}\n"
        for st in distilled.history
    )
    path = str(tmp_path / "rnad_nlhe.pt")
    loaded = load_rnad_checkpoint(path, CPU)
    for key, weight in distilled.net.state_dict().items():
        assert torch.equal(loaded.state_dict()[key], weight), key
    resume = NLHERNaDConfig(rounds=2, hands_per_round=8, d_model=32, nhead=4, num_layers=1)
    resume = replace(resume, resume_from=path, anchor_ema=0.1, out_dir=str(tmp_path / "rnad"))
    assert [st.round_idx for st in train_rnad_nlhe(resume).history] == [1, 2]
    saved = torch.load(tmp_path / "rnad" / "rnad_nlhe.pt", weights_only=False)
    assert saved["opt_state_dict"]["state"][0]["step"].item() == 2
    for key, weight in loaded.state_dict().items():
        assert torch.equal(saved["reg_state_dict"][key], weight), key


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"rounds": 0}, "rounds must be a positive integer, got 0"),
        ({"hands_per_round": -1}, "hands_per_round must be a positive integer, got -1"),
        ({"steps_per_round": 0}, "steps_per_round must be a positive integer, got 0"),
        ({"num_layers": 0}, "num_layers must be a positive integer, got 0"),
        ({"nhead": 5}, "d_model 32 must be divisible by nhead 5"),
        ({"min_players": 7, "max_players": 9}, "Deep CFR plays at most 6 players, got 9"),
        ({"lr": -1.0}, "min_lr must be a number in .0, lr=-1.0., got 0.0001"),
        ({"min_players": 5, "max_players": 4}, "Tables seat 2 to 9 players, got 5 to 4"),
        ({"odd_seat_share": 1.5}, r"odd_seat_share must be in \[0, 1\], got 1.5"),
    ],
)
def test_distillation_rejects_invalid_config(overrides: dict[str, float], message: str) -> None:
    with pytest.raises(ValueError, match=message):
        distill_blueprint_to_rnad(CALLER, replace(TINY, **overrides))


def test_distillation_rejects_an_advantage_blueprint() -> None:
    with pytest.raises(ValueError, match="needs a strategy blueprint, got 'advantage'"):
        distill_blueprint_to_rnad(DeepCFRPolicy(CALLER.model, mode="advantage"), TINY)
