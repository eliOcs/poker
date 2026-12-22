"""Tests for flop board features, 49-turn Flop-End PBS oracle, and dataset generator."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    FLOP_CLUSTERS,
    FLOP_COMBOS,
    CompactTurnCFVNet,
    export_turn_cfv_bin,
    extract_flop_board_features,
    flop_valid_opp_mass,
    generate_flop_pbs_dataset,
    solve_flop_end_pbs,
)


def test_extract_flop_board_features_and_valid_opp_mass() -> None:
    with pytest.raises(ValueError, match="3 valid"):
        extract_flop_board_features(np.array([0, 1], dtype=np.int32))
    with pytest.raises(ValueError, match="3 distinct"):
        extract_flop_board_features(np.array([5, 5, 10], dtype=np.int32))

    # Ah(50), 8h(26), 3c(4) -> two-tone, unpaired, ace-high
    b3 = np.array([50, 26, 4], dtype=np.int32)
    bf, cl = extract_flop_board_features(b3)
    assert bf.shape == (8,)
    assert cl.shape == (FLOP_COMBOS,)
    assert pytest.approx(float(bf[0]), abs=1e-6) == 2.0 / 3.0
    assert float(bf[1]) == 1.0
    assert float(bf[3]) == 0.0
    assert float(bf[7]) == 1.0
    assert int(cl.min()) >= 0 and int(cl.max()) < FLOP_CLUSTERS
    live = [c for c in range(52) if c not in {50, 26, 4}]
    pairs = [(live[i], live[j]) for i in range(49) for j in range(i + 1, 49)]
    # Kh(46)+Qh(42) -> nut FD (3); 7h(22)+6h(18) -> plain FD (2); 5d(13)+4s(11) -> SD (1); Ac(48)+Ad(49) -> top set (0, bin 15)
    assert int(cl[pairs.index((42, 46))]) % 4 == 3
    assert int(cl[pairs.index((18, 22))]) % 4 == 2
    assert int(cl[pairs.index((11, 13))]) % 4 == 1
    assert int(cl[pairs.index((48, 49))]) == 15 * 4

    # Exact card-removal mass: for uniform 1/1176, each hand has 47*46/2 = 1081 disjoint opponents.
    uni = torch.full((FLOP_COMBOS,), 1.0 / FLOP_COMBOS)
    v1 = flop_valid_opp_mass(uni)
    v2 = flop_valid_opp_mass(uni[None])
    assert torch.allclose(v1, torch.full_like(v1, 1081.0 / FLOP_COMBOS), atol=1e-5)
    assert torch.allclose(v2[0], v1, atol=1e-6)


def test_solve_flop_end_pbs_chance_factor_and_zero_sum() -> None:
    b3 = np.array([48, 37, 14], dtype=np.int32)
    r = torch.full((FLOP_COMBOS,), 1.0 / FLOP_COMBOS)
    net = CompactTurnCFVNet(hidden_dim=8).eval()
    with pytest.raises(ValueError, match="1D reaches"):
        solve_flop_end_pbs(b3, 2.0, r[:10], r, net, iters=2)
    with pytest.raises(ValueError, match="non-negative"):
        solve_flop_end_pbs(b3, -0.5, r, r, net, iters=2)

    # Constant +0.5/-0.5 head bias proves exact 1/45 chance weighting on spr=0 checkdown.
    const_net = CompactTurnCFVNet(hidden_dim=8).eval()
    with torch.no_grad():
        for p in const_net.parameters():
            p.zero_()
        const_net.head.bias[:FLOP_CLUSTERS].fill_(0.5)
        const_net.head.bias[FLOP_CLUSTERS:].fill_(-0.5)
    sol0 = solve_flop_end_pbs(b3, 0.0, r, r, const_net, iters=2)
    vo1 = flop_valid_opp_mass(r)
    assert torch.allclose(sol0.cfv_p0, 0.5 * vo1, atol=1e-5)
    assert torch.allclose(sol0.cfv_p1, -0.5 * vo1, atol=1e-5)

    # General positive SPR with random weights preserves exact zero-sum.
    torch.manual_seed(5)
    rand_net = CompactTurnCFVNet(hidden_dim=8).eval()
    sol = solve_flop_end_pbs(b3, 3.0, r, r, rand_net, iters=6)
    zs = float((r * sol.cfv_p0).sum() + (r * sol.cfv_p1).sum())
    assert abs(zs) < 1e-5
    assert pytest.approx(float(sol.m0.sum()), abs=1e-5) == 1.0


def test_generate_flop_pbs_dataset_and_cli(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    net_path = export_turn_cfv_bin(CompactTurnCFVNet(hidden_dim=8), tmp_path / "turn.bin")
    with pytest.raises(ValueError, match="Invalid dataset"):
        generate_flop_pbs_dataset(tmp_path / "bad.npz", net_path, num_samples=0)

    out_path = tmp_path / "flop.npz"
    cmd = f"generate-flop-pbs --out {out_path} --turn-net {net_path} --samples 4 --iters 4 --all-in-frac 0.5 --seed 3 --device cpu"
    cli_main(cmd.split())
    assert "Generated 4 49-turn Flop-End PBSs" in capsys.readouterr().out
    data = np.load(out_path)
    assert data["boards"].shape == (4, 3)
    assert data["cfv0"].shape == (4, FLOP_COMBOS) and data["m0"].shape == (4, FLOP_CLUSTERS)
    assert float(data["spr"].min()) == 0.0 and float(data["spr"].max()) > 0.0
