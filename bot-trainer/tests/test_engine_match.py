"""Tests for duplicate matches against the live Node engine."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest
import torch
from scripted_policies import AlwaysFold

from deepcfr.arena import EngineChoice, SubprocessEnginePlayer, state_to_engine_request
from deepcfr.cli import main
from deepcfr.engine_match import NetworkPlayer, play_deal, play_engine_match
from deepcfr.export import export_policy_dcp
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.games.cards import CardId, format_card
from deepcfr.games.nlhe6max import apply_concrete_action
from deepcfr.games.nlhe6max_state import (
    CALL_ACTION,
    FOLD_ACTION,
    NLHEState,
    RaiseAction,
)
from deepcfr.games.tables import TableBatch, deal_tables, sample_tables
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import save_checkpoint
from deepcfr.rnad import NLHERNaDConfig, load_rnad_checkpoint, train_rnad_nlhe

NODE_SERVE_SCRIPT = Path(__file__).resolve().parents[2] / "src" / "backend" / "deepcfr" / "serve.js"


@pytest.fixture(scope="module")
def blueprint(tmp_path_factory: pytest.TempPathFactory) -> Path:
    torch.manual_seed(4)
    folder = tmp_path_factory.mktemp("engine-match")
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=32, card_embed_dim=8, num_blocks=1
    )
    save_checkpoint(
        folder / "model.pt",
        strategy_net=net,
        advantage_net=net,
        config=NLHETrainConfig(iterations=1),
        iteration=1,
    )
    return export_policy_dcp(folder / "model.pt", folder / "model.dcp")


def _heads_up_tables(count: int) -> TableBatch:
    return sample_tables(
        np.random.default_rng(3), count, players=(2, 2), stack_range_bb=(100.0, 100.0)
    )


class _Player:
    """Raises to a fixed amount when it can open the betting, and calls everything else."""

    def __init__(self, open_to: int | None = None) -> None:
        self._open_to = open_to

    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        if self._open_to is not None and not state.history:
            return [EngineChoice(RaiseAction(to=self._open_to), p=1.0)]
        return [EngineChoice(CALL_ACTION, p=1.0)]


class _CheckOrFold:
    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        facing_bet = state.current_bet > state.street_bets[state.acting_seat]
        return [EngineChoice(FOLD_ACTION if facing_bet else CALL_ACTION, p=1.0)]


def test_plays_the_challenger_in_both_occupied_seats() -> None:
    dealt = next(deal_tables(np.random.default_rng(1), _heads_up_tables(1)))
    small_blind = dealt.button
    big_blind = next(
        s for s, chips in enumerate(dealt.initial_stacks) if chips and s != dealt.button
    )

    hands = play_deal(7, dealt, _CheckOrFold(), _Player(open_to=1000), seed=5)

    assert {hand.seat: hand.challenger_bb for hand in hands} == {small_blind: -0.5, big_blind: -1.0}


def test_requests_hold_no_card_that_the_acting_player_cannot_see() -> None:
    dealt = next(deal_tables(np.random.default_rng(1), _heads_up_tables(1)))
    hand = dealt.clone()
    apply_concrete_action(hand, CALL_ACTION, in_place=True)
    apply_concrete_action(hand, CALL_ACTION, in_place=True)

    request = state_to_engine_request(hand, 0)

    assert request["stacks"].count(0) == 4
    seen = [*dealt.hole[hand.acting_seat], *dealt.board[:3]]
    text = json.dumps(request)
    assert [c for c in map(format_card, map(CardId, range(52))) if f'"{c}"' in text] == [
        format_card(c) for c in sorted(seen)
    ]


def test_tells_the_engine_what_a_full_ring_tournament_is_played_for() -> None:
    tables = sample_tables(
        np.random.default_rng(6),
        1,
        players=(9, 9),
        stack_range_bb=(10.0, 30.0),
        tournament_share=1.0,
    )
    tables.prizes[0] = [0.5, 0.3, 0.2, 0, 0, 0, 0, 0]
    tables.others[0] = [2500, 4000] + [0] * 62

    request = state_to_engine_request(next(deal_tables(np.random.default_rng(1), tables)), 0)

    assert request["stacks"] == tuple(tables.stacks[0].tolist())
    assert request.get("tournament") == {"prizes": [0.5, 0.3, 0.2], "others": [2500, 4000]}


def test_scores_tournament_hands_in_prizes_won_over_the_baseline() -> None:
    tables = _heads_up_tables(1)
    tables.prizes[0, 0] = 1.0
    tables.others[0, 0] = 10000
    dealt = next(deal_tables(np.random.default_rng(1), tables))
    shover, folder = _Player(open_to=10000), _CheckOrFold()

    against_itself = list(play_deal(0, dealt, folder, folder, seed=5))
    won = {hand.seat: hand.challenger_bb for hand in play_deal(0, dealt, shover, folder, seed=5)}

    assert [hand.challenger_bb for hand in against_itself] == [0.0, 0.0]
    assert won[dealt.button] == pytest.approx(1.5)


def test_the_node_engine_answers_a_raise_outside_its_menu_and_searches_the_turn(
    blueprint: Path,
) -> None:
    dealt = next(deal_tables(np.random.default_rng(1), _heads_up_tables(1)))
    hand = dealt.clone()
    for action in (RaiseAction(to=337), *[CALL_ACTION] * 3):
        apply_concrete_action(hand, action, in_place=True)

    with SubprocessEnginePlayer(
        "node", [str(NODE_SERVE_SCRIPT), "serve", "--blueprint", str(blueprint)]
    ) as engine:
        strategy = engine.query_strategy(hand)

    assert sum(choice.p for choice in strategy) == pytest.approx(1.0)
    assert engine.decisions == {(2, "search"): 1}


def _scripted_engine(answer: str, *args: Path) -> SubprocessEnginePlayer:
    script = f"""
import json, pathlib, sys, time
print('{{"ready": true}}', flush=True)
for line in sys.stdin:
    {answer}
    print(json.dumps(reply), flush=True)
"""
    return SubprocessEnginePlayer(sys.executable, ["-c", script, *map(str, args)])


def test_a_failed_request_stops_every_worker(tmp_path: Path) -> None:
    failure, answered = tmp_path / "failure", tmp_path / "answered"

    def failing() -> SubprocessEnginePlayer:
        return _scripted_engine(
            "pathlib.Path(sys.argv[1]).touch(); reply = {'id': 0, 'error': 'boom'}", failure
        )

    def calls_after_the_failure() -> SubprocessEnginePlayer:
        return _scripted_engine(
            """while not pathlib.Path(sys.argv[1]).exists(): time.sleep(0.001)
    with open(sys.argv[2], 'a') as log: log.write('.')
    choice = {'type': 'call', 'p': 1}
    reply = {'id': json.loads(line)['id'], 'source': 'search', 'strategy': [choice]}""",
            failure,
            answered,
        )

    challengers = [failing, calls_after_the_failure]
    tables = _heads_up_tables(1000)

    with pytest.raises(RuntimeError, match="Bot engine error: boom"):
        play_engine_match(
            lambda: challengers.pop()(), calls_after_the_failure, tables, seed=1, workers=2
        )

    assert len(answered.read_text()) < len(tables)


def test_an_engine_breaks_even_against_itself(
    blueprint: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    out = tmp_path / "match" / "hands.jsonl"
    engines = ["--challenger", str(blueprint), "--baseline", str(blueprint)]
    options = ["--max-players", "2", "--deals", "2", "--workers", "2", "--out", str(out)]
    main(["engine-match", *engines, *options])

    report = capsys.readouterr().out
    assert "The challenger wins +0.0 +/- 0.0 BB/100 over 2 deals (4 hands)" in report
    assert "preflop search: " in report
    hands = [json.loads(line) for line in out.read_text().splitlines()]
    assert [hand["deal"] for hand in hands] == [0, 0, 1, 1]


def test_a_network_challenges_the_engine_without_searching(
    blueprint: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    config = NLHERNaDConfig(rounds=1, hands_per_round=8, d_model=32, out_dir=str(tmp_path))
    trained = train_rnad_nlhe(config)
    players = ["--challenger", str(trained.checkpoint_path), "--baseline", str(blueprint)]
    options = ["--max-players", "2", "--deals", "2", "--out", str(tmp_path / "hands.jsonl")]
    main(["engine-match", *players, *options])

    report = capsys.readouterr().out
    assert "over 2 deals (4 hands)" in report
    assert "preflop network: " in report
    assert "search" not in report


def test_a_network_player_mixes_its_legal_actions_as_the_network_does() -> None:
    dealt = next(deal_tables(np.random.default_rng(1), _heads_up_tables(1)))

    strategy = NetworkPlayer(AlwaysFold(d_model=32)).query_strategy(dealt)

    likely = max(strategy, key=lambda choice: choice.p)
    assert likely.action == FOLD_ACTION
    assert likely.p == pytest.approx(1.0, abs=0.01)
    assert sum(choice.p for choice in strategy) == pytest.approx(1.0)


def test_copies_the_node_engine_and_reports_how_far_the_copy_plays_from_it(
    blueprint: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    config = NLHERNaDConfig(rounds=1, hands_per_round=8, d_model=32, out_dir=str(tmp_path))
    start = str(train_rnad_nlhe(config).checkpoint_path)
    options = [
        "--deals",
        "12",
        "--epochs",
        "1",
        "--min-players",
        "4",
        "--max-players",
        "4",
        "--device",
        "cpu",
    ]
    folder = ["--out-dir", str(tmp_path / "copy")]
    main(["engine-copy", "--blueprint", str(blueprint), "--start", start, *options, *folder])

    report = capsys.readouterr().out
    assert report.startswith("Learned from ")
    assert "  preflop blueprint: " in report
    assert load_rnad_checkpoint(tmp_path / "copy" / "rnad_nlhe.pt", torch.device("cpu"))
