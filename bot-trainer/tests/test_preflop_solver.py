"""Tests for GPU-batched 169-class HU Preflop DCFR+ solver and preflop-verify CLI."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.games.preflop_equity import PREFLOP_EQUITY_HU, preflop_hand_index
from deepcfr.pbs import (
    PREFLOP_CLASSES,
    PREFLOP_DISJOINT_MATRIX,
    PreflopCFVNet,
    build_preflop_tree,
    export_preflop_cfv_bin,
    preflop_exploitability,
    solve_preflop_pbs,
)


def _equity_leaf_net() -> PreflopCFVNet:
    """Deterministic PreflopCFVNet returning (HU_equity - 0.5) for both players."""
    net = PreflopCFVNet(hidden_dim=16).eval()
    eq_shift = torch.tensor(PREFLOP_EQUITY_HU, dtype=torch.float32) - 0.5
    with torch.no_grad():
        for p in net.parameters():
            p.zero_()
        net.head.bias[:PREFLOP_CLASSES].copy_(eq_shift)
        net.head.bias[PREFLOP_CLASSES:].copy_(eq_shift)
    return net


def test_disjoint_matrix_exact_combinatorics() -> None:
    assert PREFLOP_DISJOINT_MATRIX.shape == (PREFLOP_CLASSES, PREFLOP_CLASSES)
    assert np.allclose(PREFLOP_DISJOINT_MATRIX, PREFLOP_DISJOINT_MATRIX.T, atol=1e-6)
    aa = preflop_hand_index((48, 49))
    aks = preflop_hand_index((48, 44))
    twos = preflop_hand_index((0, 1))
    assert float(PREFLOP_DISJOINT_MATRIX[aa, aa]) == pytest.approx(1.0 / 6.0, abs=1e-6)
    assert float(PREFLOP_DISJOINT_MATRIX[aa, aks]) == pytest.approx(0.5, abs=1e-6)
    assert float(PREFLOP_DISJOINT_MATRIX[aa, twos]) == pytest.approx(1.0, abs=1e-6)


def test_preflop_solver_equilibrium_and_tree_bounds() -> None:
    net = _equity_leaf_net()
    stacks = torch.tensor([10.0, 100.0, 200.0])
    res = solve_preflop_pbs(stacks, net, iters=128)
    expl = preflop_exploitability(res, stacks, net)
    assert expl.shape == (3,)
    assert float(expl.max()) < 0.03  # < 3 BB/100 even at 200 BB deep
    assert float((res.ev_p0_bb + res.ev_p1_bb).abs().max()) < 1e-5
    # AA should never fold at SB root; 72o should fold or rarely play aggressively vs strong leaf
    aa = preflop_hand_index((48, 49))
    s72o = preflop_hand_index((20, 1))
    assert float(res.root_strategy[2, 0, aa]) < 0.01  # AA fold prob < 1%
    assert float(res.cfv_p1[2, aa]) > float(res.cfv_p1[2, s72o]) + 1.0

    # Custom reach shape + validation errors
    m_uni = torch.ones(1, PREFLOP_CLASSES) / PREFLOP_CLASSES
    res1 = solve_preflop_pbs(torch.tensor([20.0]), net, reach_p0=m_uni, reach_p1=m_uni, iters=16)
    assert res1.root_strategy.shape[0] == 1

    with pytest.raises(ValueError, match="strictly >"):
        build_preflop_tree(torch.tensor([1.0]))
    with pytest.raises(ValueError, match="max_raises"):
        build_preflop_tree(torch.tensor([20.0]), max_raises=0)
    with pytest.raises(ValueError, match="iters"):
        solve_preflop_pbs(torch.tensor([20.0]), net, iters=0)
    with pytest.raises(ValueError, match="169-class"):
        solve_preflop_pbs(torch.tensor([20.0]), net, reach_p0=torch.ones(1, 10))


def test_preflop_verify_cli(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    net_path = export_preflop_cfv_bin(_equity_leaf_net(), tmp_path / "pf.bin")
    cli_main(
        f"preflop-verify --preflop-net {net_path} --stack-bb 100 --iters 32 --device cpu".split()
    )
    out = capsys.readouterr().out
    assert "[Preflop PBS]" in out and "SB root:" in out
