"""Tests for 2-6 player ActionSequenceTransformer and multi-player NLHE RNaD."""

from __future__ import annotations

import math
import os
from collections.abc import Callable
from dataclasses import fields, replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.features import (
    HAND_BOARD_OFFSET,
    LEGAL_ACTION_OFFSET,
    SEAT_OFFSET,
    HandBoardCache,
)
from deepcfr.games.abstraction import ACT_ALL_IN, ACT_CHECK_CALL, ACT_FOLD, NUM_ACTIONS
from deepcfr.games.cards import parse_card
from deepcfr.games.nlhe6max import (
    apply_abstract_action,
    apply_concrete_action,
    deal_hand,
    sample_random_hands,
)
from deepcfr.games.nlhe6max_state import (
    NUM_SEATS,
    VISIBLE_BOARD_CARDS,
    CallAction,
    ConcreteAction,
    FoldAction,
    FoldedSeat,
    NLHEState,
    RaiseAction,
)
from deepcfr.native.rnad_rollout import NativeRNaDBatch
from deepcfr.rnad import (
    ActionSequenceTransformer,
    NLHERNaDConfig,
    NLHERNaDResult,
    collate_sequences,
    encode_action_sequence,
    encode_action_sequences_batch,
    masked_log_softmax,
    neurd_policy_loss,
    nlhe_trainer,
    train_rnad_nlhe,
    vtrace_regularized_returns,
    vtrace_regularized_returns_batch,
)
from deepcfr.rnad.nlhe_trainer import (
    collect_batch,
    collect_trajectories,
    read_rnad_checkpoint,
    sample_six_seat_hands,
)
from deepcfr.rnad.transformer import (
    ACTION_TOKEN_DIM,
    MAX_ACTION_SEQ,
    STATE_FEAT_DIM,
    EncodedSequence,
)


def _replay(open_to: int) -> tuple[EncodedSequence, EncodedSequence]:
    holes = [
        (parse_card(p[:2]), parse_card(p[3:]))
        for p in ("As Kd", "Qh Qc", "Js Ts", "9d 8d", "7c 6c", "5h 4h")
    ]
    board = (
        parse_card("Kc"),
        parse_card("7s"),
        parse_card("2d"),
        parse_card("3h"),
        parse_card("9c"),
    )
    st = deal_hand(button=0, stacks=[10_000] * 6, hole=holes, board=board)
    root_seq = encode_action_sequence(st)
    acts: tuple[ConcreteAction, ...] = (
        FoldAction(),
        RaiseAction(open_to),
        CallAction(),
        RaiseAction(10_000),
    )
    for act in acts:
        st = apply_concrete_action(st, act)
    return root_seq, encode_action_sequence(st)


def test_action_sequence_transformer_encodes_all_records_and_attends_to_sizing() -> None:
    root_seq, seq_small = _replay(250)
    _, seq_big = _replay(600)
    assert root_seq.state_feats.shape == (STATE_FEAT_DIM,)
    assert root_seq.action_tokens.shape == (MAX_ACTION_SEQ, ACTION_TOKEN_DIM)
    assert bool(root_seq.action_pad_mask.all()) and not any(seq_small.action_pad_mask[:4])
    assert seq_small.action_tokens[0, 10] == 1.0 and seq_small.action_tokens[1, 12] == 1.0
    assert seq_small.action_tokens[2, 11] == 1.0 and seq_small.action_tokens[3, 13] == 1.0
    assert seq_big.action_tokens[1, 14] > seq_small.action_tokens[1, 14]

    torch.manual_seed(7)
    net = ActionSequenceTransformer(d_model=32, nhead=4, num_layers=1, card_embed_dim=16)
    for head in (net.policy_head, net.value_head):
        torch.nn.init.normal_(head.weight, std=0.1)
    logits, values = net(*collate_sequences([root_seq, seq_small, seq_big], torch.device("cpu")))
    assert torch.isfinite(logits).all() and torch.isfinite(values).all()
    assert not torch.allclose(logits[1], logits[2], atol=1e-5)


def _playout_plies(num_seats: int) -> list[list[NLHEState]]:
    rng = np.random.default_rng(num_seats)
    hands = sample_random_hands(rng, 24, num_seats=num_seats, stack_mode="variable")
    plies: list[list[NLHEState]] = []
    while live := [st for st in hands if not st.is_terminal]:
        plies.append([st.clone() for st in live])
        for st in live:
            legal = st.legal_actions()
            raises = legal.raises()
            wants_raise = bool(raises) and rng.random() < 0.15
            action = raises[rng.integers(len(raises))].action_id if wants_raise else ACT_CHECK_CALL
            apply_abstract_action(st, action, legal, in_place=True)
    return plies


def _assert_encodes_like_single_states(
    states: list[NLHEState], hb_cache: HandBoardCache | None
) -> None:
    legals = [st.legal_actions() for st in states]
    batch = encode_action_sequences_batch(states, legals, hb_cache=hb_cache)
    for state, legal, actual in zip(states, legals, batch, strict=True):
        expected = encode_action_sequence(state, legal)
        for field in EncodedSequence.__dataclass_fields__:
            got, want = getattr(actual, field), getattr(expected, field)
            assert got.dtype == want.dtype and np.array_equal(got, want), field


@pytest.mark.parametrize("num_seats", [2, 6])
def test_batch_encoding_matches_single_states_with_cold_and_warm_cache(num_seats: int) -> None:
    plies = _playout_plies(num_seats)
    mixed_streets = [st for ply in plies for st in ply]
    assert {st.street for st in mixed_streets} == {0, 1, 2, 3}
    _assert_encodes_like_single_states(mixed_streets, None)

    hb_cache: HandBoardCache = {}
    for ply in plies:
        _assert_encodes_like_single_states(ply, hb_cache)
    hand_boards = {
        (st.hole[st.acting_seat], st.board[: VISIBLE_BOARD_CARDS[st.street]])
        for st in mixed_streets
    }
    assert hb_cache.keys() == hand_boards and len(hand_boards) < len(mixed_streets)
    _assert_encodes_like_single_states(mixed_streets, hb_cache)


def test_batched_vtrace_matches_each_trajectory_and_ignores_padding() -> None:
    lengths = [1, 5, 3, 1, 4]
    gen = torch.Generator().manual_seed(11)
    valid = torch.arange(6) < torch.tensor(lengths).unsqueeze(1)
    rewards, values = (torch.randn((5, 6), generator=gen) * 4.0 for _ in range(2))
    log_probs = [torch.log(torch.rand((5, 6), generator=gen)) for _ in range(3)]
    columns = [torch.where(valid, x, torch.nan) for x in (rewards, values, *log_probs)]
    options = {"eta": 0.3, "rho_bar": 0.9, "c_bar": 0.8}
    targets, advantages = vtrace_regularized_returns_batch(*columns, valid, **options)
    for row, n in enumerate(lengths):
        expected = vtrace_regularized_returns(*(x[row, :n] for x in columns), **options)
        for actual, want in zip((targets[row], advantages[row]), expected, strict=True):
            torch.testing.assert_close(actual[:n], want, rtol=0.0, atol=1e-6)
            assert not actual[n:].any()


@pytest.mark.parametrize("num_active", [2, 3, 4, 5, 6])
def test_six_seat_hands_fund_the_button_and_empty_random_other_seats(num_active: int) -> None:
    hands = sample_six_seat_hands(np.random.default_rng(num_active), 100, num_active)
    empty_offsets: set[int] = set()
    for st in hands:
        empty = [s for s in range(NUM_SEATS) if st.seats[s] == FoldedSeat(0)]
        assert st.num_seats == NUM_SEATS and len(empty) == NUM_SEATS - num_active
        assert all((st.initial_stacks[s] == 0) == (s in empty) for s in range(NUM_SEATS))
        empty_offsets |= {(s - st.button) % NUM_SEATS for s in empty}
    assert empty_offsets == (set() if num_active == NUM_SEATS else {1, 2, 3, 4, 5})


@pytest.mark.parametrize("num_active", [1, 7])
def test_six_seat_hands_reject_impossible_player_counts(num_active: int) -> None:
    with pytest.raises(ValueError):
        sample_six_seat_hands(np.random.default_rng(0), 1, num_active)


def test_vtrace_regularized_returns_and_neurd_policy_loss_exact_values() -> None:
    rewards, values = torch.tensor([0.0, 4.0]), torch.tensor([1.0, 2.0])
    t_lp, b_lp, r_lp = (torch.log(torch.tensor(p)) for p in ([0.5, 0.8], [0.25, 0.8], [0.5, 0.4]))
    v_tgt, adv = vtrace_regularized_returns(rewards, values, t_lp, b_lp, r_lp, eta=0.5)
    r1 = 4.0 - 0.5 * math.log(2.0)
    assert v_tgt.tolist() == pytest.approx([r1, r1], abs=1e-5)
    assert adv.tolist() == pytest.approx([(r1 - 1.0) / 0.25, (r1 - 2.0) / 0.8], abs=1e-5)

    logits = torch.tensor([[0.2, -0.2, 5.0]], requires_grad=True)
    neurd_policy_loss(
        logits, torch.tensor([[True, True, False]]), torch.tensor([[1.0, -1.0, 0.0]]), step_size=0.5
    ).backward()
    assert logits.grad is not None and logits.grad[0, 0].item() < 0.0 < logits.grad[0, 1].item()
    assert logits.grad[0, 2].item() == 0.0


@pytest.mark.parametrize("cli_flags", [[], ["--no-native"]])
def test_rnad_train_updates_policy_and_saves_loadable_checkpoint(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], cli_flags: list[str]
) -> None:
    base = NLHERNaDConfig(rounds=3, hands_per_round=10, d_model=32, anchor_every=1, eta=0.5)
    base = replace(base, use_native=not cli_flags)
    res, frozen = train_rnad_nlhe(base), train_rnad_nlhe(replace(base, anchor_every=10))
    assert res.checkpoint_path is None and len(res.history) == 3
    assert float(res.net.policy_head.weight.abs().max().item()) > 0.0
    assert not torch.allclose(res.net.policy_head.weight, frozen.net.policy_head.weight)

    hu = NLHERNaDConfig(hands_per_round=16, min_players=2, max_players=2, d_model=32, eta=1.0)
    rng, dev = np.random.default_rng(1), torch.device("cpu")
    trajs = collect_trajectories(res.net, ActionSequenceTransformer(d_model=32), rng, hu, dev)
    assert any(
        len(t) >= 2 and t[0].seq.action_pad_mask.all() and abs(t[0].reward) > 1e-6 for t in trajs
    )
    steps = [r for t in trajs for r in t]
    seat_cols = slice(SEAT_OFFSET - HAND_BOARD_OFFSET, LEGAL_ACTION_OFFSET - HAND_BOARD_OFFSET)
    seats = np.stack([r.seq.state_feats[seat_cols] for r in steps]).reshape(-1, NUM_SEATS, 4)
    live_by_offset = seats[:, :, 2]
    assert (live_by_offset.sum(axis=1) == 2).all() and live_by_offset.any(axis=0).all()
    unacted = 0.5 * sum(
        len(t) == 1 and t[0].seq.action_pad_mask.all() and t[0].action_idx == 0 for t in trajs
    )
    opp_kl = sum(r.behav_log_p - r.reg_log_p for r in steps if not r.seq.action_pad_mask.all())
    assert sum(r.reward for r in steps) + unacted == pytest.approx(opp_kl, abs=1e-5)

    raw = "rnad-train --rounds 2 --hands-per-round 10 --d-model 32 --anchor-every 2 --device cpu"
    raw += " --nhead 8 --num-layers 3 --micro-batch-size 5 --anchor-ema 0.25 --min-lr 1e-5"
    raw += " --exploration-eps 0.25 --update-epochs 2"
    cli_main([str(x) for x in raw.split()] + ["--out-dir", str(tmp_path), *cli_flags])
    assert "[RNaD NLHE] round=  2" in capsys.readouterr().out
    ckpt = torch.load(tmp_path / "rnad_nlhe.pt", map_location="cpu", weights_only=False)
    saved = ckpt["config"]
    assert saved.use_native == (not cli_flags)
    assert (saved.nhead, saved.num_layers, saved.micro_batch_size) == (8, 3, 5)
    assert (saved.anchor_ema, saved.min_lr) == (0.25, 1e-5)
    assert (saved.exploration_eps, saved.update_epochs) == (0.25, 2)
    loaded = ActionSequenceTransformer(d_model=32, nhead=8, num_layers=3)
    loaded.load_state_dict(ckpt["state_dict"])
    logits, _ = loaded(*collate_sequences(list(_replay(250)), dev))
    assert float((logits.max(-1).values - logits.min(-1).values).max().item()) > 1e-6


def test_native_training_rejects_table_sizes_it_cannot_deal() -> None:
    with pytest.raises(ValueError, match="3-4 player rollouts; use rnad-train --no-native"):
        train_rnad_nlhe(NLHERNaDConfig(min_players=3, max_players=4, d_model=32))


TINY = NLHERNaDConfig(rounds=2, hands_per_round=8, d_model=32, anchor_every=10)
FROZEN_LR = 1e-12
CPU = torch.device("cpu")


def _taken_log_probs(net: ActionSequenceTransformer, batch: NativeRNaDBatch) -> np.ndarray:
    columns = (batch.card_ids, batch.state_feats, batch.action_tokens, batch.action_pad_mask)
    with torch.no_grad():
        logits, _ = net(*map(torch.as_tensor, columns))
    log_p = masked_log_softmax(logits, torch.as_tensor(batch.legal_mask)).double().numpy()
    return log_p[np.arange(len(log_p)), batch.actions]


@pytest.mark.parametrize("use_native", [False, True])
def test_exploring_rollouts_keep_regularized_rewards_zero_sum(use_native: bool) -> None:
    cfg = replace(TINY, hands_per_round=32, max_players=2, eta=0.5)
    cfg = replace(cfg, use_native=use_native, exploration_eps=0.25)
    torch.manual_seed(3)
    net, reg_net = (ActionSequenceTransformer(d_model=32).eval() for _ in range(2))
    torch.nn.init.normal_(net.policy_head.weight, std=0.1)
    batch = collect_batch(net, reg_net, np.random.default_rng(4), cfg, CPU)

    target_log_p, reg_log_p = _taken_log_probs(net, batch), _taken_log_probs(reg_net, batch)
    behav_p = 0.75 * np.exp(target_log_p) + 0.25 / batch.legal_mask.sum(axis=1)
    np.testing.assert_allclose(batch.behav_log_p, np.log(behav_p), atol=1e-5)
    np.testing.assert_allclose(batch.reg_log_p, reg_log_p, atol=1e-5)
    # The big blind has no step to credit when the button opens: no KL, and no 0.5 BB if it folds.
    opens = batch.action_pad_mask.all(axis=1)
    uncredited = 0.5 * float((batch.actions[opens] == ACT_FOLD).sum())
    penalties = 0.5 * (target_log_p - reg_log_p)[~opens]
    assert np.abs(penalties).max() > 0.1
    total = batch.rewards.sum(dtype=np.float64) + uncredited - penalties.sum()
    assert total == pytest.approx(0.0, abs=1e-5)


@pytest.mark.parametrize("use_native", [False, True])
def test_only_exploration_samples_actions_the_policy_never_takes(use_native: bool) -> None:
    net = ActionSequenceTransformer(d_model=32).eval()
    with torch.no_grad():
        net.policy_head.bias[[ACT_CHECK_CALL, ACT_FOLD]] = torch.tensor([200.0, 100.0])
    cfg = replace(TINY, hands_per_round=64, use_native=use_native)
    greedy, exploring = (
        collect_batch(net, net, np.random.default_rng(5), replace(cfg, exploration_eps=eps), CPU)
        for eps in (0.0, 0.2)
    )
    preferred = np.where(greedy.legal_mask[:, ACT_CHECK_CALL], ACT_CHECK_CALL, ACT_FOLD)
    np.testing.assert_array_equal(greedy.actions, preferred)
    assert set(exploring.actions.tolist()) == set(range(NUM_ACTIONS))
    assert exploring.legal_mask[np.arange(len(exploring.actions)), exploring.actions].all()


def test_each_update_epoch_takes_another_optimizer_step_on_the_batch(tmp_path: Path) -> None:
    (one, one_saved), (two, two_saved) = (
        _train_and_save(replace(TINY, update_epochs=epochs), tmp_path / str(epochs))
        for epochs in (1, 2)
    )
    steps = [s["opt_state_dict"]["state"][0]["step"].item() for s in (one_saved, two_saved)]
    assert steps == [TINY.rounds, 2 * TINY.rounds]
    assert [st.round_idx for st in two.history] == [1, 2]
    assert two.history[0].value_loss < one.history[0].value_loss
    one_head, two_head = (s["state_dict"]["policy_head.weight"] for s in (one_saved, two_saved))
    assert not torch.allclose(one_head, two_head, atol=1e-4)


def test_later_update_epochs_keep_the_rollout_policy_targets() -> None:
    # The NeuRD loss depends on the advantages, not on the logits being trained, so it only
    # changes between epochs if the advantages are recomputed under the updated network.
    cfg = replace(TINY, rounds=1, lr=1e-2, eta=1.0, exploration_eps=0.25)
    one, three = (train_rnad_nlhe(replace(cfg, update_epochs=n)).history[0] for n in (1, 3))
    assert three.policy_loss == pytest.approx(one.policy_loss, rel=1e-4)


def test_checkpoint_saved_before_exploration_existed_loads_with_defaults(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    names = [f.name for f in fields(TINY) if f.name not in ("exploration_eps", "update_epochs")]
    saved = replace(TINY, min_lr=1e-5, exploration_eps=0.5, update_epochs=3)
    with monkeypatch.context() as patch:
        patch.setattr(NLHERNaDConfig, "__getstate__", lambda cfg: [getattr(cfg, n) for n in names])
        torch.save({"config": saved}, tmp_path / "old.pt")
    _, loaded = read_rnad_checkpoint(tmp_path / "old.pt")
    assert loaded == replace(TINY, min_lr=1e-5)


def test_training_avoids_an_all_in_that_wins_often_but_loses_more(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rewards = np.array([15.0] * 9 + [-150.0], dtype=np.float32)  # Mean: -1.5 BB.
    spot, n = _replay(250)[0], len(rewards)
    uniform_log_p = np.full(n, -math.log(NUM_ACTIONS), dtype=np.float32)
    batch = NativeRNaDBatch(
        *(np.stack([getattr(spot, col)] * n) for col in EncodedSequence.__slots__),
        legal_mask=np.ones((n, NUM_ACTIONS), dtype=bool),
        actions=np.full(n, ACT_ALL_IN, dtype=np.int32),
        behav_log_p=uniform_log_p,
        reg_log_p=uniform_log_p,
        rewards=rewards,
        traj_lengths=np.ones(n, dtype=np.int32),
    )
    monkeypatch.setattr(nlhe_trainer, "run_native_rnad_rollout", lambda *_, **__: batch)
    result = train_rnad_nlhe(replace(TINY, rounds=1))
    logits, _ = result.net(*collate_sequences([spot], torch.device("cpu")))
    assert logits[0].argmin().item() == ACT_ALL_IN
    # Values start at 0: 0.5 * mean((reward / 50 BB)**2) = 0.5 * (9 * 0.3**2 + 3.0**2) / 10.
    assert result.history[0].value_loss == pytest.approx(0.4905)


def _read(path: str | Path) -> dict[str, Any]:
    return torch.load(path, map_location="cpu", weights_only=False)


def _train_and_save(cfg: NLHERNaDConfig, out_dir: Path) -> tuple[NLHERNaDResult, dict[str, Any]]:
    result = train_rnad_nlhe(replace(cfg, out_dir=str(out_dir)))
    assert result.checkpoint_path is not None
    return result, _read(result.checkpoint_path)


def _assert_same_weights(
    actual: dict[str, Any], expected: dict[str, Any], atol: float = 1e-7
) -> None:
    assert actual.keys() == expected.keys()
    for key, weight in expected.items():
        torch.testing.assert_close(actual[key], weight, rtol=0.0, atol=atol)


def test_resume_continues_weights_anchor_optimizer_and_round_numbers(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    first, saved = _train_and_save(TINY, tmp_path)
    assert not saved["reg_state_dict"]["policy_head.weight"].any()
    resume = replace(TINY, lr=FROZEN_LR, resume_from=first.checkpoint_path)
    resumed, continued = _train_and_save(resume, tmp_path / "resumed")
    assert [st.round_idx for st in resumed.history] == [3, 4] and continued["round_idx"] == 4
    _assert_same_weights(continued["state_dict"], saved["state_dict"])
    _assert_same_weights(continued["reg_state_dict"], saved["reg_state_dict"])
    assert continued["opt_state_dict"]["state"][0]["step"].item() == 4
    assert continued["opt_state_dict"]["param_groups"][0]["lr"] == FROZEN_LR

    raw = "rnad-train --rounds 1 --hands-per-round 8 --d-model 32 --save-every 1 --device cpu"
    cli_main([*raw.split(), "--resume", str(first.checkpoint_path), "--out-dir", str(tmp_path)])
    out = capsys.readouterr().out
    assert out.startswith("[RNaD NLHE] round=  3") and out.count("round=") == 1
    assert _read(tmp_path / "rnad_nlhe.pt")["round_idx"] == 3


def test_resume_trains_on_new_deals_instead_of_replaying_finished_rounds(tmp_path: Path) -> None:
    frozen = replace(TINY, rounds=1, lr=FROZEN_LR)
    first, _ = _train_and_save(frozen, tmp_path)
    resumed = train_rnad_nlhe(replace(frozen, resume_from=first.checkpoint_path))
    assert resumed.history[0].value_loss != pytest.approx(first.history[0].value_loss, rel=1e-3)


def test_resume_from_weights_only_checkpoint_anchors_to_its_policy(tmp_path: Path) -> None:
    _, saved = _train_and_save(TINY, tmp_path)
    legacy = tmp_path / "legacy.pt"
    torch.save({key: saved[key] for key in ("config", "state_dict")}, legacy)
    resume = replace(TINY, rounds=1, resume_from=str(legacy))
    _, continued = _train_and_save(resume, tmp_path / "resumed")
    assert continued["round_idx"] == 3
    _assert_same_weights(continued["reg_state_dict"], saved["state_dict"])
    assert continued["opt_state_dict"]["state"][0]["step"].item() == 1


def test_micro_batches_take_the_same_step_as_the_full_batch(tmp_path: Path) -> None:
    first, _ = _train_and_save(TINY, tmp_path)
    resume = replace(TINY, rounds=1, resume_from=first.checkpoint_path)
    (micro, micro_saved), (full, full_saved) = (
        _train_and_save(replace(resume, micro_batch_size=size), tmp_path / str(size))
        for size in (7, 100_000)
    )
    got, want = micro.history[0], full.history[0]
    assert (got.policy_loss, got.value_loss, got.entropy) == pytest.approx(
        (want.policy_loss, want.value_loss, want.entropy), abs=1e-5
    )
    _assert_same_weights(micro_saved["state_dict"], full_saved["state_dict"], atol=1e-5)
    micro_opt, full_opt = (s["opt_state_dict"]["state"] for s in (micro_saved, full_saved))
    for param, slots in full_opt.items():
        _assert_same_weights(micro_opt[param], slots, atol=1e-5)


def test_non_default_architecture_resumes_and_rejects_mismatches(tmp_path: Path) -> None:
    deep = replace(TINY, rounds=1, d_model=48, nhead=8, num_layers=3)
    first, _ = _train_and_save(deep, tmp_path)
    resume = replace(deep, resume_from=first.checkpoint_path)
    assert [st.round_idx for st in train_rnad_nlhe(resume).history] == [2]
    with pytest.raises(ValueError, match="nhead 8 != configured 4"):
        train_rnad_nlhe(replace(resume, nhead=4))
    with pytest.raises(ValueError, match="num_layers 3 != configured 2"):
        train_rnad_nlhe(replace(resume, num_layers=2))


@pytest.mark.parametrize(
    ("config", "message"),
    [
        (replace(TINY, nhead=0), "nhead must be a positive integer, got 0"),
        (replace(TINY, num_layers=0), "num_layers must be a positive integer, got 0"),
        (replace(TINY, micro_batch_size=-1), "micro_batch_size must be a positive integer, got -1"),
        (replace(TINY, nhead=5), "d_model 32 must be divisible by nhead 5"),
        (replace(TINY, anchor_ema=-0.1), "anchor_ema must be a number in .*, got -0.1"),
        (replace(TINY, anchor_ema=1.1), "anchor_ema must be a number in .*, got 1.1"),
        (replace(TINY, anchor_ema=math.nan), "anchor_ema must be a number in .*, got nan"),
        (replace(TINY, anchor_ema=True), "anchor_ema must be a number in .*, got True"),
        (replace(TINY, exploration_eps=-0.1), "exploration_eps must be a number in .*, got -0.1"),
        (replace(TINY, exploration_eps=1.0), "exploration_eps must be a number in .*, got 1.0"),
        (replace(TINY, exploration_eps=math.nan), "exploration_eps must be a number .*, got nan"),
        (replace(TINY, exploration_eps=True), "exploration_eps must be a number in .*, got True"),
        (replace(TINY, update_epochs=0), "update_epochs must be a positive integer, got 0"),
        (replace(TINY, update_epochs=-1), "update_epochs must be a positive integer, got -1"),
        (replace(TINY, update_epochs=True), "update_epochs must be a positive integer, got True"),
        (replace(TINY, min_lr=0.0), "min_lr must be a number in .*, got 0.0"),
        (replace(TINY, min_lr=2 * TINY.lr), "min_lr must be a number in .*, got 0.0006"),
        (replace(TINY, min_lr=math.nan), "min_lr must be a number in .*, got nan"),
        (replace(TINY, lr=math.inf, min_lr=math.inf), "min_lr must be a number in .*, got inf"),
        (replace(TINY, lr=2.0, min_lr=True), "min_lr must be a number in .*, got True"),
    ],
)
def test_training_rejects_invalid_config(config: NLHERNaDConfig, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        train_rnad_nlhe(config)


EMA = replace(TINY, rounds=1, lr=1e-2, anchor_ema=0.25)


def test_ema_policy_moves_a_fraction_of_the_way_to_the_trained_weights(tmp_path: Path) -> None:
    result, saved = _train_and_save(EMA, tmp_path)
    raw_head, ema_head = (
        saved[key]["policy_head.weight"] for key in ("state_dict", "ema_state_dict")
    )
    assert raw_head.any()
    torch.testing.assert_close(ema_head, 0.25 * raw_head)  # The policy head starts at zero.
    _assert_same_weights(result.net.state_dict(), saved["ema_state_dict"], atol=0.0)


@pytest.mark.parametrize("saved_ema", [0.25, 0.0])
def test_resume_continues_the_saved_ema_or_starts_it_from_the_policy(
    tmp_path: Path, saved_ema: float
) -> None:
    first, saved = _train_and_save(replace(EMA, anchor_ema=saved_ema), tmp_path)
    assert ("ema_state_dict" in saved) == (saved_ema > 0.0)
    before = saved["ema_state_dict" if saved_ema > 0.0 else "state_dict"]
    resume = replace(EMA, resume_from=first.checkpoint_path)
    _, continued = _train_and_save(resume, tmp_path / "resumed")
    after = continued["state_dict"]
    expected = {key: 0.75 * weight + 0.25 * after[key] for key, weight in before.items()}
    _assert_same_weights(continued["ema_state_dict"], expected, atol=1e-6)


def test_anchor_snaps_to_the_ema_policy_and_changes_later_training(tmp_path: Path) -> None:
    cfg = replace(EMA, rounds=2, anchor_every=1, eta=1.0)
    _, ema = _train_and_save(cfg, tmp_path / "ema")
    _, raw = _train_and_save(replace(cfg, anchor_ema=0.0), tmp_path / "raw")
    _assert_same_weights(ema["reg_state_dict"], ema["ema_state_dict"], atol=0.0)
    _assert_same_weights(raw["reg_state_dict"], raw["state_dict"], atol=0.0)
    ema_head, raw_head = (saved["state_dict"]["policy_head.weight"] for saved in (ema, raw))
    assert not torch.allclose(ema_head, raw_head, atol=1e-4)


def _first_moment(saved: dict[str, Any]) -> torch.Tensor:
    return saved["opt_state_dict"]["state"][0]["exp_avg"]


def _with_first_moment(saved: dict[str, Any], moment: torch.Tensor) -> dict[str, Any]:
    opt = saved["opt_state_dict"]
    slots = opt["state"][0] | {"exp_avg": moment}
    return {"opt_state_dict": opt | {"state": opt["state"] | {0: slots}}}


@pytest.mark.parametrize(
    ("corrupt", "message"),
    [
        (lambda _: {"config": replace(TINY, d_model=64)}, "d_model 64 != configured 32"),
        (lambda _: {"round_idx": -1}, "round_idx"),
        (lambda _: {"state_dict": {}}, "state_dict weights do not match"),
        (lambda _: {"reg_state_dict": None}, "missing its reg_state_dict"),
        (lambda _: {"opt_state_dict": None}, "must be a mapping"),
        (lambda _: {"opt_state_dict": {}}, "malformed"),
        (lambda s: {"opt_state_dict": s["opt_state_dict"] | {"state": {}}}, "malformed"),
        (lambda s: _with_first_moment(s, torch.zeros(1)), "does not match its network"),
        (lambda s: _with_first_moment(s, _first_moment(s) * torch.nan), "does not match"),
    ],
)
def test_resume_rejects_invalid_checkpoint(
    tmp_path: Path, corrupt: Callable[[dict[str, Any]], dict[str, Any]], message: str
) -> None:
    _, saved = _train_and_save(replace(TINY, rounds=1), tmp_path)
    bad = tmp_path / "bad.pt"
    torch.save(saved | corrupt(saved), bad)
    with pytest.raises(ValueError, match=message):
        train_rnad_nlhe(replace(TINY, resume_from=str(bad)))


@pytest.fixture
def published(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    checkpoints: list[dict[str, Any]] = []
    replace_file = os.replace

    def record_replace(src: Path, dst: Path) -> None:
        replace_file(src, dst)
        checkpoints.append(_read(dst))

    monkeypatch.setattr(os, "replace", record_replace)
    return checkpoints


@pytest.mark.parametrize(("min_lr", "expected"), [(None, [3e-3] * 3), (1e-3, [3e-3, 2e-3, 1e-3])])
def test_learning_rate_follows_a_cosine_to_min_lr_over_each_run(
    tmp_path: Path,
    published: list[dict[str, Any]],
    min_lr: float | None,
    expected: list[float],
) -> None:
    cfg = replace(TINY, rounds=3, lr=3e-3, min_lr=min_lr, save_every=1)
    first, _ = _train_and_save(cfg, tmp_path)
    _train_and_save(replace(cfg, resume_from=first.checkpoint_path), tmp_path / "resumed")
    rates = [saved["opt_state_dict"]["param_groups"][0]["lr"] for saved in published]
    assert rates == pytest.approx(expected * 2)


@pytest.mark.parametrize(("save_every", "saved_rounds"), [(0, [3]), (2, [2, 3]), (3, [3])])
def test_save_every_publishes_periodic_and_final_checkpoints(
    tmp_path: Path, published: list[dict[str, Any]], save_every: int, saved_rounds: list[int]
) -> None:
    result, final = _train_and_save(replace(TINY, rounds=3, save_every=save_every), tmp_path)
    assert [saved["round_idx"] for saved in published] == saved_rounds
    assert [p.name for p in tmp_path.iterdir()] == ["rnad_nlhe.pt"]
    _assert_same_weights(final["state_dict"], result.net.state_dict())
