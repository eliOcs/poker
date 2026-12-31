"""Tests for finding folds that an opponent should turn into raises."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import override

import pytest

from deepcfr.arena import EngineChoice
from deepcfr.cli import main
from deepcfr.games.nlhe6max_state import (
    CALL_ACTION,
    FOLD_ACTION,
    ConcreteAction,
    NLHEState,
    RaiseAction,
)
from deepcfr.raise_scan import WeakSpot, scan_raises

BUTTON, SMALL_BLIND, BIG_BLIND = 0, 1, 2
ACE = 12


class _ButtonOpens:
    """The button always raises first, the blinds fold, and the button answers a re-raise."""

    def __init__(self, open_to: int = 250, *, fold_to: tuple[int, int] = (0, 100_000)) -> None:
        self._open_to = open_to
        self._fold_to = fold_to

    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        return [EngineChoice(self._decide(state), p=1.0)]

    def _decide(self, state: NLHEState) -> ConcreteAction:
        if state.acting_seat != BUTTON:
            return FOLD_ACTION
        if not state.history:
            return RaiseAction(to=self._open_to)
        smallest, largest = self._fold_to
        return FOLD_ACTION if smallest <= state.current_bet <= largest else CALL_ACTION


def _scan(
    engine: _ButtonOpens, stacks_bb: Sequence[float] = (100, 100, 100), min_chance: float = 0.01
) -> dict[int, WeakSpot]:
    spots = scan_raises(engine, stacks_bb, deals=10, min_chance=min_chance, seed=1)
    return {spot.seat: spot for spot in spots}


def test_a_player_who_always_folds_loses_the_pot_to_any_re_raise() -> None:
    spots = _scan(_ButtonOpens())
    spot = spots[BIG_BLIND]

    assert set(spots) == {SMALL_BLIND, BIG_BLIND}
    assert (spot.line, spot.raise_bb, spot.folds, spot.ci95_bb) == (
        "raise 2.5, fold",
        4.0,
        1.0,
        0.0,
    )
    assert spot.folds_needed == pytest.approx(3 / 7)
    assert spot.gain_bb == pytest.approx(4.0)
    assert spot.gain_bb_per_100 == pytest.approx(400 / 3)


def test_a_raise_that_is_always_called_loses_all_it_risks() -> None:
    spot = _scan(_ButtonOpens(fold_to=(0, 0)))[BIG_BLIND]

    assert (spot.folds, spot.raise_bb, spot.gain_bb) == (0.0, 4.0, -3.0)


def test_picks_the_size_that_makes_opponents_fold() -> None:
    assert _scan(_ButtonOpens(fold_to=(1600, 1700)))[BIG_BLIND].raise_bb == 16.25


def test_risks_no_more_than_the_deepest_opponent_left_can_call() -> None:
    spot = _scan(_ButtonOpens(fold_to=(1100, 100_000)), stacks_bb=(12, 100, 100))[BIG_BLIND]

    assert spot.raise_bb == 12.0


def test_does_not_count_on_an_all_in_player_to_fold() -> None:
    assert _scan(_ButtonOpens(open_to=1000), stacks_bb=(10, 100, 100)) == {}


def test_skips_spots_that_come_up_too_rarely() -> None:
    assert _scan(_ButtonOpens(), min_chance=1.1) == {}


class _ButtonOpensAces(_ButtonOpens):
    """The button plays nothing but a pair of aces."""

    @override
    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        aces = all(card // 4 == ACE for card in state.hole[BUTTON])
        if state.acting_seat == BUTTON and not state.history and not aces:
            return [EngineChoice(FOLD_ACTION, p=1.0)]
        return super().query_strategy(state)


class _FoldsByHighCard(_ButtonOpens):
    """The button folds to 4 BB when its high card is even, and to 6.25 BB when it is odd."""

    @override
    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        even = max(card // 4 for card in state.hole[BUTTON]) % 2 == 0
        self._fold_to = (400, 400) if even else (625, 625)
        return super().query_strategy(state)


def test_scores_a_raise_on_other_deals_than_it_was_chosen_by() -> None:
    # The 20 deals to choose by favor 6.25 BB. In the 20 to score by, 8 fold to it and 12 to 4 BB.
    spots = scan_raises(_FoldsByHighCard(), (100, 100, 100), deals=1, min_chance=0.01, seed=11)
    spot = next(spot for spot in spots if spot.seat == BIG_BLIND)

    pot, risked = 4.0, 5.25
    error = (0.4 * 0.6 / 19) ** 0.5 * (pot + risked)
    assert (spot.raise_bb, spot.folds) == (6.25, 0.4)
    assert spot.gain_bb == pytest.approx(0.4 * pot - 0.6 * risked)
    assert spot.ci95_bb == pytest.approx(1.96 * error)


def test_measures_the_noise_of_a_spot_that_most_batches_of_deals_never_reach() -> None:
    spots = scan_raises(_ButtonOpensAces(), (100, 100, 100), deals=100, min_chance=0.001, seed=1)

    after_aces = [spot for spot in spots if spot.line == "raise 2.5, fold"]
    assert [(spot.folds, spot.ci95_bb) for spot in after_aces] == [(1.0, 0.0)]


def test_refuses_to_score_a_spot_without_deals() -> None:
    with pytest.raises(ValueError, match=r"too few deals to score a raise after: raise 2.5"):
        list(scan_raises(_ButtonOpensAces(), (100, 100, 100), deals=1, min_chance=0.001, seed=1))


# The button raises to 2.5 BB and folds to a re-raise, and the blinds always fold.
_ENGINE = """
console.log(JSON.stringify({ ready: true }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, actions } = JSON.parse(line);
  const move = actions.length ? { type: "fold" } : { type: "raise", to: 250 };
  console.log(JSON.stringify({ id, source: "blueprint", strategy: [{ ...move, p: 1 }] }));
});
"""


@pytest.mark.parametrize("stacks", [["100"], ["100", "100", "100"]])
def test_reports_the_weak_spots_of_an_engine_and_writes_them_all(
    stacks: list[str], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    engine, out = tmp_path / "engine.cjs", tmp_path / "new" / "spots.jsonl"
    engine.write_text(_ENGINE)
    options = f"--blueprint none --players 3 --deals-per-batch 10 --engine {engine} --out {out}"

    main(["scan-raises", *options.split(), "--stacks-bb", *stacks])

    written = [json.loads(line)["seat"] for line in out.read_text().splitlines()]
    assert written == [SMALL_BLIND, BIG_BLIND]
    assert capsys.readouterr().out == (
        "Raising wins in 2 of 2 spots: at least +266.67 BB/100 in all\n"
        "  +133.33 BB/100  raise 2.5: raise to 4, all fold 100.0% (needs 46.7%)\n"
        "  +133.33 BB/100  raise 2.5, fold: raise to 4, all fold 100.0% (needs 42.9%)\n"
    )


def test_refuses_stacks_for_another_number_of_players(tmp_path: Path) -> None:
    options = f"--blueprint none --players 6 --stacks-bb 20 50 100 --out {tmp_path / 'spots.jsonl'}"

    with pytest.raises(SystemExit, match="3 stacks given for 6 players"):
        main(["scan-raises", *options.split()])
