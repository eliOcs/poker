"""Tests for GPU-batched depth-limited HU Turn PBS solver and exploitability."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    TURN_COMBOS,
    CompactTurnCFVNet,
    export_turn_cfv_bin,
    solve_turn_pbs,
    turn_exploitability,
)


def test_solve_turn_pbs_validation() -> None:
    net = CompactTurnCFVNet(hidden_dim=8)
    b4 = np.array([[0, 5, 10, 15]], dtype=np.int32)
    spr = torch.tensor([2.0])
    r = torch.full((1, TURN_COMBOS), 1.0 / TURN_COMBOS)
    with pytest.raises(ValueError, match="iters"):
        solve_turn_pbs(b4, spr, r, r, net, iters=0)
    with pytest.raises(ValueError, match="boards4"):
        solve_turn_pbs(np.zeros((1, 3), dtype=np.int32), spr, r, r, net, iters=2)
    with pytest.raises(ValueError, match="reach"):
        solve_turn_pbs(b4, spr, r[:, :10], r, net, iters=2)


@pytest.mark.parametrize("emb_dim", [0, 16])
def test_turn_solver_zero_sum_convergence_and_scale_invariance(emb_dim: int) -> None:
    torch.manual_seed(11)
    net = CompactTurnCFVNet(hidden_dim=16, emb_dim=emb_dim).eval()
    rng = np.random.default_rng(19)
    boards = torch.tensor([[0, 13, 27, 42], [4, 18, 33, 50]], dtype=torch.int32)
    spr = torch.tensor([0.6, 5.0], dtype=torch.float32)
    r0 = torch.from_numpy(rng.dirichlet(np.ones(TURN_COMBOS), size=2).astype(np.float32))
    r1 = torch.from_numpy(rng.dirichlet(np.ones(TURN_COMBOS), size=2).astype(np.float32))

    res_early = solve_turn_pbs(boards, spr, r0, r1, net, iters=4)
    res_late = solve_turn_pbs(boards, spr, r0, r1, net, iters=64)

    zs = ((r0 * res_late.cfv_p0).sum(dim=1) + (r1 * res_late.cfv_p1).sum(dim=1)).abs()
    assert float(zs.max()) < 1e-5
    assert torch.allclose(
        res_late.root_strategy.sum(dim=1), torch.ones((2, TURN_COMBOS)), atol=1e-5
    )

    expl_early = turn_exploitability(res_early, spr, r0, r1, net)
    expl_late = turn_exploitability(res_late, spr, r0, r1, net)
    assert float(expl_late.mean()) < float(expl_early.mean())
    assert float(expl_late.max()) < 0.03

    tiny = 2.0**-24
    expl_tiny = turn_exploitability(res_late, spr, r0 * tiny, r1 * tiny, net)
    assert torch.allclose(expl_late, expl_tiny, rtol=1e-4, atol=1e-5)


def test_turn_verify_cli(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    net_path = export_turn_cfv_bin(CompactTurnCFVNet(hidden_dim=8), tmp_path / "turn.bin")
    cli_main(
        [
            "turn-verify",
            "--turn-net",
            str(net_path),
            "--batch",
            "2",
            "--iters",
            "8",
            "--device",
            "cpu",
        ]
    )
    out = capsys.readouterr().out
    assert "[Turn PBS] batch=2 iters=8" in out
    assert "expl mean=" in out
