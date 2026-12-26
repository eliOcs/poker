"""Tests for GPU-batched depth-limited HU Flop PBS solver and exploitability."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    FLOP_COMBOS,
    CompactTurnCFVNet,
    export_flop_cfv_bin,
    flop_exploitability,
    solve_flop_pbs,
)


@pytest.mark.parametrize("emb_dim", [0, 16])
def test_solve_flop_pbs_validation_convergence_and_cli(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], emb_dim: int
) -> None:
    torch.manual_seed(7)
    net = CompactTurnCFVNet(hidden_dim=16, emb_dim=emb_dim).eval()
    b3 = np.array([[0, 14, 48], [5, 19, 37]], dtype=np.int32)
    spr = torch.tensor([1.0, 8.0], dtype=torch.float32)
    rng = np.random.default_rng(23)
    r0 = torch.from_numpy(rng.dirichlet(np.ones(FLOP_COMBOS), size=2).astype(np.float32))
    r1 = torch.from_numpy(rng.dirichlet(np.ones(FLOP_COMBOS), size=2).astype(np.float32))

    with pytest.raises(ValueError, match="iters"):
        solve_flop_pbs(b3, spr, r0, r1, net, iters=0)
    with pytest.raises(ValueError, match="boards3"):
        solve_flop_pbs(np.zeros((2, 4), dtype=np.int32), spr, r0, r1, net, iters=2)
    with pytest.raises(ValueError, match="reach"):
        solve_flop_pbs(b3, spr, r0[:, :10], r1, net, iters=2)

    early = solve_flop_pbs(torch.from_numpy(b3), spr, r0, r1, net, iters=4)
    late = solve_flop_pbs(b3, spr, r0, r1, net, iters=64)
    zs = ((r0 * late.cfv_p0).sum(dim=1) + (r1 * late.cfv_p1).sum(dim=1)).abs()
    assert float(zs.max()) < 1e-5
    assert torch.allclose(late.root_strategy.sum(dim=1), torch.ones((2, FLOP_COMBOS)), atol=1e-5)

    expl_early = flop_exploitability(early, spr, r0, r1, net)
    expl_late = flop_exploitability(late, spr, r0, r1, net)
    assert float(expl_late.mean()) < float(expl_early.mean())
    assert float(expl_late.max()) < 0.03
    tiny = 2.0**-24
    assert torch.allclose(
        expl_late, flop_exploitability(late, spr, r0 * tiny, r1 * tiny, net), rtol=1e-4, atol=1e-5
    )

    fp = export_flop_cfv_bin(net, tmp_path / "flop.bin")
    cli_main(f"flop-verify --flop-net {fp} --batch 2 --iters 8 --device cpu".split())
    assert "[Flop PBS] batch=2 iters=8" in capsys.readouterr().out
