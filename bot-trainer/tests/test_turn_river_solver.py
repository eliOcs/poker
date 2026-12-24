"""Tests for the joint HU turn+river solver against a hand-solvable game."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.games.cards import parse_card
from deepcfr.pbs import TURN_COMBOS, solve_turn_river

_BOARD = np.sort([parse_card(c) for c in ("As", "Ks", "Qs", "Js")]).astype(np.int32)
_LIVE = [c for c in range(52) if c not in _BOARD]
_HANDS = [(a, b) for i, a in enumerate(_LIVE) for b in _LIVE[i + 1 :]]
_NUTS, _AIR, _BLUFF_CATCHER = (
    _HANDS.index((min(a, b), max(a, b)))
    for a, b in ((parse_card(h[:2]), parse_card(h[2:])) for h in ("Ts2c", "3d4h", "9s8s"))
)


def _range(weights: dict[int, float]) -> torch.Tensor:
    r = torch.zeros(TURN_COMBOS)
    for hand, weight in weights.items():
        r[hand] = weight
    return r


def test_polar_range_bluffs_both_streets_at_the_theoretical_rate() -> None:
    # Two pot-sized bets take the whole stack. Each makes the caller indifferent when 2/3 of the
    # bets are good, so 4/9 of the turn bets are the nuts: 5 bluffs for every 4. Holding the nuts
    # 1/3 of the time then wins 3/4 of the pot, less a sliver for the river that ties the board.
    polar, catcher = _range({_NUTS: 1.0, _AIR: 2.0}), _range({_BLUFF_CATCHER: 1.0})
    sol = solve_turn_river(_BOARD, 4.0, polar, catcher, iters=80, bet_fractions=(1.0,))

    check, bet_pot = sol.turn_strategies[0][0, :2]
    assert float(bet_pot[_NUTS]) > 0.95
    assert float(bet_pot[_AIR]) == pytest.approx(5 / 8, abs=0.05)
    assert float(check[_AIR]) == pytest.approx(3 / 8, abs=0.05)
    assert sol.ev_p0 == pytest.approx(0.25, abs=0.01)
    assert sol.exploitability < 0.005


def test_rejects_spots_it_cannot_solve() -> None:
    r = _range({_NUTS: 1.0})
    with pytest.raises(ValueError, match="4-card board"):
        solve_turn_river(_BOARD[:3], 1.0, r, r)
    for no_deal in (torch.zeros(TURN_COMBOS), r):
        with pytest.raises(ValueError, match="dealt together"):
            solve_turn_river(_BOARD, 1.0, r, no_deal)


def test_turn_river_verify_cli(capsys: pytest.CaptureFixture[str]) -> None:
    cli_main(
        ["turn-river-verify", "--batch", "1", "--iters", "2", "--seed", "3", "--device", "cpu"]
    )
    out = capsys.readouterr().out
    assert "[Turn+river] spots=1 iters=2" in out and "expl mean=" in out
