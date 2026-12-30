"""Tests for the fast GPU HU flop+turn+river solver (exact checkdown + pay115 rivers)."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from deepcfr.cli import main
from deepcfr.games.cards import parse_card
from deepcfr.pbs import FLOP_COMBOS, solve_flop_pay115

_DEV = "cuda" if torch.cuda.is_available() else "cpu"
_BOARD = np.sort([parse_card(c) for c in ("2c", "2d", "2h")]).astype(np.int32)
_LIVE = [c for c in range(52) if c not in _BOARD]
_HANDS = [(a, b) for i, a in enumerate(_LIVE) for b in _LIVE[i + 1 :]]


def _range(weights: dict[str, float]) -> torch.Tensor:
    r = torch.zeros(FLOP_COMBOS)
    for hand, weight in weights.items():
        a, b = sorted(parse_card(hand[k : k + 2]) for k in (0, 2))
        r[_HANDS.index((a, b))] = weight
    return r


def test_fast_flop_solver_matches_theoretical_polar_share() -> None:
    polar, catcher = _range({"2sKs": 1.0, "4c5d": 3.0}), _range({"AhAc": 1.0})
    sol = solve_flop_pay115(
        _BOARD, 1.0, polar, catcher, iters=60, kr=16, k_buckets=16, bet_fractions=(0.5,)
    )
    assert sol.ev_p0 == pytest.approx(2 / 5 - 1 / 2, abs=0.03)


def test_fast_flop_solver_leaves_little_to_win_from_polar_ranges_mixed_with_other_hands() -> None:
    other_hands = torch.full((FLOP_COMBOS,), 0.3 / FLOP_COMBOS)
    polar = _range({"2sKs": 0.25, "4c5d": 0.75}) + other_hands
    catcher = _range({"AhAc": 1.0}) + other_hands
    sol = solve_flop_pay115(
        _BOARD, 1.0, polar, catcher, iters=60, kr=16, k_buckets=16, bet_fractions=(0.5,)
    )
    assert sol.exploitability < 0.08


def test_fast_flop_solver_converges_on_wide_ranges_and_rejects_invalid_inputs() -> None:
    r_all = torch.ones(FLOP_COMBOS, device=_DEV)
    early = solve_flop_pay115(
        _BOARD, 3.0, r_all, r_all, iters=1, kr=48, k_buckets=16, inner_river_iters=1
    )
    solved = solve_flop_pay115(_BOARD, 3.0, r_all, r_all, iters=60, kr=12, k_buckets=16)
    assert early.exploitability > 0.30
    assert solved.exploitability < 0.05

    for args, kw, msg in [
        ((_BOARD[:2], 1.0, r_all, r_all), {}, "3-card board"),
        ((_BOARD, 1.0, r_all, r_all), {"kr": 5}, "kr must divide"),
        ((_BOARD, 1.0, _range({"2sKs": 1.0}), _range({"2sKs": 1.0})), {}, "dealt together"),
        ((_BOARD, 1e-8, _range({"2sKs": 1.0}), _range({"AhAc": 1.0})), {}, "no chips left"),
    ]:
        with pytest.raises(ValueError, match=msg):
            solve_flop_pay115(*args, **kw)


def test_cli_solve_flop_fast_flag(capsys: pytest.CaptureFixture[str]) -> None:
    cmd = (
        f"solve-flop --fast --board 2c2d2h --pot 10 --stack 10 --oop 2sKs,4c5d --ip AhAc "
        f"--bets 0.5 --iters 6 --device {_DEV}"
    ).split()
    main(cmd)
    assert "Out of position wins" in capsys.readouterr().out
