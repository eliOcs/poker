"""Tests for the joint HU flop+turn+river solver against a hand-solvable game."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from deepcfr.games.cards import parse_card
from deepcfr.pbs import FLOP_COMBOS, solve_flop_turn_river

_BOARD = np.sort([parse_card(c) for c in ("2c", "2d", "2h")]).astype(np.int32)
_LIVE = [c for c in range(52) if c not in _BOARD]
_HANDS = [(a, b) for i, a in enumerate(_LIVE) for b in _LIVE[i + 1 :]]


def _range(weights: dict[str, float]) -> torch.Tensor:
    r = torch.zeros(FLOP_COMBOS)
    for hand, weight in weights.items():
        a, b = sorted(parse_card(hand[k : k + 2]) for k in (0, 2))
        r[_HANDS.index((a, b))] = weight
    return r


def test_polar_range_wins_its_theoretical_share_over_two_bets() -> None:
    # Aces lose to quads and beat the air, but for 1 runout in 100. The stack goes in with a
    # half-pot bet and a quarter-pot all-in, which leave the aces indifferent when 3/4 of the first
    # bets go on to the second and 5/6 of those are quads. So 5/8 of the first bets are quads, and
    # with 3 hands of air for every quads, 1/4 / (5/8) of the range bets and wins the pot.
    device = "cuda" if torch.cuda.is_available() else "cpu"
    polar = _range({"2sKs": 1.0, "4c5d": 3.0}).to(device)
    catcher = _range({"AhAc": 1.0}).to(device)
    sol = solve_flop_turn_river(_BOARD, 1.0, polar, catcher, iters=30, bet_fractions=(0.5,))
    assert sol.ev_p0 == pytest.approx(2 / 5 - 1 / 2, abs=0.005)
    assert sol.exploitability < 0.04


def test_rejects_flops_it_cannot_solve() -> None:
    r = _range({"2sKs": 1.0})
    with pytest.raises(ValueError, match="3-card board"):
        solve_flop_turn_river(_BOARD[:2], 1.0, r, r)
    with pytest.raises(ValueError, match="dealt together"):
        solve_flop_turn_river(_BOARD, 1.0, r, r)
    with pytest.raises(ValueError, match="no chips left to bet"):
        solve_flop_turn_river(_BOARD, 1e-8, r, _range({"AhAc": 1.0}))
