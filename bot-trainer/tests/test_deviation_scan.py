"""Tests for finding other actions that win against an engine."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import cast

import numpy as np
import pytest

from deepcfr.arena import EngineChoice, SubprocessEnginePlayer
from deepcfr.cli import main
from deepcfr.deviation_scan import Deviation, scan_deviations, summarize_deviations
from deepcfr.games.nlhe6max_state import (
    CALL_ACTION,
    FOLD_ACTION,
    ConcreteAction,
    NLHEState,
    RaiseAction,
    Street,
)
from deepcfr.games.tables import sample_tables


class _Engine:
    """Plays by a fixed rule, in place of an engine in another process."""

    def __init__(self, decide: Callable[[NLHEState], ConcreteAction]) -> None:
        self._decide = decide

    def __enter__(self) -> _Engine:
        return self

    def __exit__(self, *_exc: object) -> None: ...

    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        return [EngineChoice(self._decide(state), p=1.0)]


def _is_facing_a_bet(state: NLHEState) -> bool:
    return state.current_bet > state.street_bets[state.acting_seat]


def _check_or_fold(state: NLHEState) -> ConcreteAction:
    return FOLD_ACTION if _is_facing_a_bet(state) else CALL_ACTION


def _limp_then_fold(state: NLHEState) -> ConcreteAction:
    return CALL_ACTION if state.street == 0 else _check_or_fold(state)


def _scan(
    decide: Callable[[NLHEState], ConcreteAction],
    street: Street,
    *,
    deals: int = 40,
    players: int = 3,
    tournament_share: float = 0.0,
) -> list[Deviation]:
    tables = sample_tables(
        np.random.default_rng(1),
        deals,
        players=(players, players),
        stack_range_bb=(100.0, 100.0),
        tournament_share=tournament_share,
    )
    return scan_deviations(
        lambda: cast("SubprocessEnginePlayer", _Engine(decide)), tables, street, seed=2, workers=2
    )


def test_any_raise_wins_the_blinds_from_players_who_always_fold() -> None:
    gains = {(d.instead, d.gain_bb) for d in _scan(_check_or_fold, 0) if d.instead != "call"}

    # The button wins 1.5 BB instead of nothing, and the small blind 1 BB instead of losing 0.5.
    raises = ("raise 0.5 pot", "raise 1 pot", "raise 2 pot", "all-in")
    assert gains == {(size, 1.5) for size in raises}


def test_scores_a_bet_on_the_turn_against_the_average_river_card() -> None:
    found = _scan(_limp_then_fold, 2)

    assert {(d.played, len(d.hole), len(d.board), d.pot_bb) for d in found} == {
        ("check", 4, 8, 3.0)
    }
    # A bet wins the pot of 3 BB for sure. Checking wins a share of it: all, a half or a third on
    # each of the 36 cards that can come, as the empty seats hold cards too.
    shares = np.array([1 - d.gain_bb / 3 for d in found if d.instead == "all-in"])
    assert ((shares >= 0) & (shares <= 1)).all()
    assert shares * 36 * 6 == pytest.approx(np.round(shares * 36 * 6))
    assert len(set(shares)) > 3


def test_going_all_in_against_players_who_always_call_multiplies_the_result() -> None:
    found = _scan(lambda _: CALL_ACTION, 3)

    gains = {d.gain_bb for d in found if d.instead == "all-in"}
    assert {-99.0, 198.0} <= gains <= {-99.0, 0.0, 49.5, 198.0}


def test_tries_neither_illegal_actions_nor_the_one_just_played() -> None:
    found = _scan(
        lambda hand: CALL_ACTION if hand.history else RaiseAction(to=10_000), 0, players=2
    )

    assert {(d.played, d.instead, d.choices) for d in found} == {
        *(("raise", size, 5) for size in ("raise 0.5 pot", "raise 1 pot", "raise 2 pot")),
        *(("raise", "call", 5), ("raise", "fold", 5)),
        ("call", "fold", 1),
    }


def test_leaves_out_sizes_that_are_nearly_all_in() -> None:
    found = _scan(lambda hand: CALL_ACTION if hand.history else RaiseAction(to=3_000), 0, players=2)

    # Of 100 BB, raising 30 BB by the pot would take 90 and by twice the pot more than there is.
    answers = {d.instead for d in found if d.played == "call"}
    assert answers == {"fold", "raise 0.5 pot", "all-in"}


def test_refuses_hands_that_play_for_prizes() -> None:
    with pytest.raises(ValueError, match="no hand can play for prizes"):
        _scan(_check_or_fold, 0, tournament_share=1.0)


def _deviation(deal: int, instead: str, *, gain_bb: float, choices: int = 1) -> Deviation:
    return Deviation(
        deal=deal,
        players=2,
        seat=0,
        played="fold",
        instead=instead,
        choices=choices,
        gain_bb=gain_bb,
        pot_bb=3.0,
        hole="AsKs",
        board="",
    )


def test_adds_up_what_a_change_wins_over_all_deals() -> None:
    found = [
        _deviation(0, "call", gain_bb=-1.0),
        _deviation(0, "all-in", gain_bb=3.0, choices=3),
        _deviation(0, "all-in", gain_bb=1.0, choices=3),
    ]

    best, worst = summarize_deviations(found, deals=2)

    # Two players share the 3 x 3 + 3 x 1 BB of the first deal, and the second deal adds nothing.
    assert (best.instead, best.tries, best.gain_bb_per_100) == ("all-in", 2, 300.0)
    assert best.ci95_bb_per_100 == pytest.approx(100 * 1.96 * 3.0)
    assert (worst.instead, worst.gain_bb_per_100) == ("call", -25.0)


_CALLING_ENGINE = """
console.log(JSON.stringify({ ready: true }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id } = JSON.parse(line);
  console.log(JSON.stringify({ id, source: "search", strategy: [{ type: "call", p: 1 }] }));
});
"""


def _scan_river_command(folder: Path, *, deals: int) -> Path:
    engine, out = folder / "engine.cjs", folder / "new" / "changes.jsonl"
    engine.write_text(_CALLING_ENGINE)
    options = f"--blueprint none --engine {engine} --street river --out {out} --deals {deals}"
    main(["scan-deviations", *options.split(), "--max-players", "2", "--workers", "2"])
    return out


def test_reports_every_kind_of_change_and_writes_each_try(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    out = _scan_river_command(tmp_path, deals=10)

    written = [json.loads(line) for line in out.read_text().splitlines()]
    assert [change["deal"] for change in written] == [deal for deal in range(10) for _ in range(2)]
    title, *kinds = capsys.readouterr().out.splitlines()
    assert title == "20 changes tried on the river over 10 deals"
    assert {kind.split(":")[0] for kind in kinds} == {
        f"  check -> {change['instead']}" for change in written
    }


def test_refuses_a_single_deal(tmp_path: Path) -> None:
    with pytest.raises(SystemExit, match="one deal cannot show how much results vary"):
        _scan_river_command(tmp_path, deals=1)
