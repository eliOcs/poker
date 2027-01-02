"""Tests for training a fresh opponent against a fixed policy."""

from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch
from scripted_policies import AlwaysFold, AlwaysRaise

from deepcfr.cli import main as cli_main
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.games.icm import prize_pressure
from deepcfr.games.nlhe6max import apply_abstract_action
from deepcfr.games.nlhe6max_state import FoldRecord, NLHEState
from deepcfr.games.tables import TableBatch, deal_tables, sample_tables
from deepcfr.rnad import (
    ActionSequenceTransformer,
    NLHERNaDConfig,
    PolicyFn,
    collate_sequences,
    encode_action_sequences_batch,
    load_rnad_checkpoint,
    play_match,
    rnad_policy,
    train_attacker,
    train_rnad_nlhe,
)

CPU = torch.device("cpu")
ATTACK = NLHERNaDConfig(
    rounds=25,
    hands_per_round=256,
    min_players=3,
    max_players=3,
    d_model=32,
    eta=0.0,
    lr=3e-3,
    exploration_eps=0.1,
)


def _winnings(hero: PolicyFn, target: PolicyFn) -> float:
    tables = sample_tables(
        np.random.default_rng(9), 400, players=(3, 3), stack_range_bb=(20.0, 200.0)
    )
    return play_match(hero, target, tables, seed=1, device=CPU).bb_per_100


@pytest.mark.parametrize("live", [False, True])
def test_attacker_learns_to_steal_from_players_who_always_fold(live: bool) -> None:
    torch.manual_seed(0)
    start, target = ActionSequenceTransformer(d_model=32), rnad_policy(AlwaysFold(d_model=32))
    weights = {name: weight.clone() for name, weight in start.state_dict().items()}
    attacker = train_attacker(target, start, ATTACK, live=live)
    # Raising every hand wins 100 BB/100 three-handed from them.
    assert _winnings(attacker, target) > max(40.0, _winnings(rnad_policy(start), target) + 20.0)
    assert all(torch.equal(start.state_dict()[name], weights[name]) for name in weights)


def _random_decisions(tables: TableBatch) -> list[NLHEState]:
    rng = np.random.default_rng(4)
    hands, seen = list(deal_tables(rng, tables)), []
    weights = [0.5, 1.0, 0.3, 0.1, 0.1, 0.1, 0.05, 0.03]
    while hands := [state for state in hands if not state.is_terminal]:
        seen += [state.clone() for state in hands]
        for state in hands:
            legal = state.legal_actions()
            action = (np.array(legal.mask()) * rng.random(NUM_ACTIONS) * weights).argmax()
            apply_abstract_action(state, action, legal, in_place=True)
    return seen


def _live_engine_searches(state: NLHEState) -> bool:
    for_prizes = state.stakes is not None and abs(prize_pressure(state.stakes)).max() >= 0.1
    if for_prizes and state.street == 0:
        return False
    folded_before = sum(
        isinstance(record.action, FoldRecord) and record.street < state.street
        for record in state.history
    )
    started = sum(stack > 0 for stack in state.initial_stacks) - folded_before
    return started <= (3 if state.street == 3 else 2)


@pytest.mark.parametrize("players", [(2, 6), (7, 9)])
def test_live_attacker_plays_like_the_target_where_the_live_engine_searches(
    players: tuple[int, int],
) -> None:
    raiser = rnad_policy(AlwaysRaise(d_model=32))
    net = ActionSequenceTransformer(d_model=32)
    attacker = train_attacker(raiser, net, replace(ATTACK, rounds=1), live=True)
    tables = sample_tables(
        np.random.default_rng(3),
        120,
        players=players,
        stack_range_bb=(20.0, 200.0),
        tournament_share=0.5,
    )
    states = _random_decisions(tables)
    legals = [state.legal_actions() for state in states]
    infosets = list(collate_sequences(encode_action_sequences_batch(states, legals), CPU))
    legal_mask = torch.tensor([legal.mask() for legal in legals])
    follows = (attacker(infosets, legal_mask) == raiser(infosets, legal_mask)).all(dim=1)
    searched = [_live_engine_searches(state) for state in states]
    np.testing.assert_array_equal(follows.numpy(), searched)
    assert {st.street for st, search in zip(states, searched, strict=True) if search} >= {1, 2, 3}


def test_an_attacker_cannot_be_regularized() -> None:
    net = ActionSequenceTransformer(d_model=32)
    with pytest.raises(ValueError, match="eta must be 0"):
        train_attacker(rnad_policy(net), net, replace(ATTACK, eta=0.2))


def test_a_live_attacker_cannot_be_saved_because_its_network_is_only_part_of_it() -> None:
    net = ActionSequenceTransformer(d_model=32)
    with pytest.raises(ValueError, match="cannot be saved"):
        train_attacker(rnad_policy(net), net, replace(ATTACK, out_dir="unused"), live=True)


def test_rnad_attack_cli_scores_the_attacker_on_new_deals(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    trained = train_rnad_nlhe(
        NLHERNaDConfig(rounds=1, hands_per_round=8, d_model=32, out_dir=str(tmp_path))
    )
    raw = "--rounds 2 --hands-per-round 16 --deals 5 --max-players 3 --min-players 3 --device cpu"
    checkpoint = str(trained.checkpoint_path)
    command = ["rnad-attack", "--start", checkpoint, "--opponent", checkpoint, *raw.split()]
    cli_main([*command, "--out-dir", str(tmp_path / "attacker")])
    assert load_rnad_checkpoint(tmp_path / "attacker" / "rnad_nlhe.pt", CPU)
    assert capsys.readouterr().out.startswith("[RNaD Attack] deals=5 | hands=15 | ")
    with pytest.raises(ValueError, match="searches every heads-up decision"):
        cli_main([*command, "--live", "--min-players", "2", "--max-players", "2"])
