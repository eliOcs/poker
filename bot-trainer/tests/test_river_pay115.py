"""Tests for the GPU K-bucket pay115 river continuation turn solver."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from deepcfr.cli import main
from deepcfr.games.cards import parse_card
from deepcfr.pbs import TURN_COMBOS, solve_turn_pay115

_DEV = "cuda" if torch.cuda.is_available() else "cpu"
_BOARD = np.sort([parse_card(c) for c in ("2c", "2d", "2h", "7s")]).astype(np.int32)
_LIVE = [c for c in range(52) if c not in _BOARD]
_HANDS = [(a, b) for i, a in enumerate(_LIVE) for b in _LIVE[i + 1 :]]


def _idx(hand: str) -> int:
    a, b = sorted(parse_card(hand[k : k + 2]) for k in (0, 2))
    return _HANDS.index((a, b))


def _range(weights: dict[str, float]) -> torch.Tensor:
    r = torch.zeros(TURN_COMBOS)
    for hand, weight in weights.items():
        r[_idx(hand)] = weight
    return r


def test_turn_pay115_matches_theoretical_polar_share() -> None:
    polar, catcher = _range({"2sKs": 1.0, "4c5d": 3.0}).to(_DEV), _range({"AhAc": 1.0}).to(_DEV)
    opts = {"k_buckets": 16, "bet_fractions": (0.5,), "raise_fractions": ()}
    sol = solve_turn_pay115(_BOARD, 1.0, polar, catcher, iters=120, kr=24, **opts)
    assert sol.ev_p0 == pytest.approx(2 / 5 - 1 / 2, abs=0.015)
    assert sol.exploitability < 0.03
    assert float(sol.strategies[0][0, 1, _idx("2sKs")]) > 0.85
    early = solve_turn_pay115(
        _BOARD, 1.0, polar, catcher, iters=1, kr=48, inner_river_iters=1, **opts
    )
    assert early.exploitability > 0.08


def test_turn_pay115_handles_deep_spr_and_rejects_invalid_inputs() -> None:
    r0, r1 = (
        _range({"2sKs": 1.0, "4c5d": 1.0}).to(_DEV),
        _range({"AhAc": 1.0, "KdQc": 1.0}).to(_DEV),
    )
    sol = solve_turn_pay115(
        _BOARD, 4.0, r0, r1, iters=8, kr=24, k_buckets=8, inner_river_iters=2, bet_fractions=(0.5,)
    )
    assert np.isfinite(sol.ev_p0) and sol.exploitability >= 0.0
    for args, kw, msg in [
        ((_BOARD[:3], 1.0, r0, r1), {}, "4-card board"),
        ((_BOARD, 1.0, r0, r1), {"kr": 5}, "kr must divide"),
        ((_BOARD, 1.0, _range({"2sKs": 1.0}), _range({"2sKs": 1.0})), {}, "dealt together"),
        ((_BOARD, 1e-8, _range({"2sKs": 1.0}), _range({"AhAc": 1.0})), {}, "no chips left"),
    ]:
        with pytest.raises(ValueError, match=msg):
            solve_turn_pay115(*args, **kw)


def test_cli_solve_turn_fast_flag(capsys: pytest.CaptureFixture[str]) -> None:
    cmd = (
        f"solve-turn --fast --board 2c2d2h7s --pot 10 --stack 10 --oop 2sKs,4c5d --ip AhAc "
        f"--bets 0.5 --raises --iters 8 --device {_DEV}"
    ).split()
    main(cmd)
    assert "Out of position wins" in capsys.readouterr().out
