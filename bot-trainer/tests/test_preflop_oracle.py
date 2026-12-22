"""Tests for 169-class Preflop-End PBS oracle, card removal, and dataset generation."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.games.preflop_equity import preflop_hand_index
from deepcfr.pbs import (
    PREFLOP_CLASSES,
    PREFLOP_COMBOS,
    CompactTurnCFVNet,
    encode_preflop_spr_features,
    expand_class_range,
    export_flop_cfv_bin,
    generate_preflop_pbs_dataset,
    preflop_valid_opp_mass,
    sample_preflop_range,
    solve_preflop_end_pbs,
)


def test_preflop_valid_opp_mass_and_helpers() -> None:
    uni = torch.full((PREFLOP_COMBOS,), 1.0 / PREFLOP_COMBOS)
    valid = preflop_valid_opp_mass(uni)
    assert torch.allclose(valid, torch.full_like(valid, 1225.0 / 1326.0), atol=1e-6)
    assert preflop_valid_opp_mass(torch.stack([uni, uni], dim=0)).shape == (2, PREFLOP_COMBOS)

    m_aa = np.zeros(PREFLOP_CLASSES, dtype=np.float32)
    m_aa[preflop_hand_index((48, 49))] = 1.0
    r_aa = torch.from_numpy(expand_class_range(m_aa))
    assert torch.allclose(
        preflop_valid_opp_mass(r_aa)[r_aa > 0], torch.full((6,), 1.0 / 6.0), atol=1e-6
    )

    spr_f = encode_preflop_spr_features(np.array([0.0, 100.0, 200.0], dtype=np.float32))
    assert spr_f.shape == (3, 4) and np.all(np.isfinite(spr_f))
    assert float(spr_f[0, 2]) == pytest.approx(1.0) and float(spr_f[2, 3]) == pytest.approx(1.0)

    rng = np.random.default_rng(7)
    for _ in range(40):
        r = sample_preflop_range(rng)
        assert r.shape == (PREFLOP_COMBOS,) and float(r.sum()) == pytest.approx(1.0, abs=1e-5)
    with pytest.raises(ValueError):
        expand_class_range(np.zeros(PREFLOP_CLASSES, dtype=np.float32))


def _const_leaf_net(p0_ev: float) -> CompactTurnCFVNet:
    net = CompactTurnCFVNet(hidden_dim=16).eval()
    with torch.no_grad():
        for param in net.parameters():
            param.zero_()
        net.head.bias[:64].fill_(p0_ev)
        net.head.bias[64:].fill_(-p0_ev)
    return net


def test_solve_preflop_end_pbs_exact_values_and_blockers() -> None:
    net = _const_leaf_net(0.15)
    aa = preflop_hand_index((48, 49))
    twos = preflop_hand_index((0, 1))
    aks = preflop_hand_index((48, 44))
    m0 = np.zeros(PREFLOP_CLASSES, dtype=np.float32)
    m0[aa], m0[twos] = 0.5, 0.5
    m1 = np.zeros(PREFLOP_CLASSES, dtype=np.float32)
    m1[aks] = 1.0
    r0, r1 = torch.from_numpy(expand_class_range(m0)), torch.from_numpy(expand_class_range(m1))

    # Exact blocker weighting: each AA blocks 2/4 AKs combos (vo1=0.5), 22 blocks 0/4 (vo1=1.0)
    # => w0[AA] = 1/3, w0[22] = 2/3.
    sol0 = solve_preflop_end_pbs(0.0, r0, r1, net, num_flops=8, iters=8, seed=5)
    assert float(sol0.w0[aa]) == pytest.approx(1.0 / 3.0, abs=1e-5)
    assert float(sol0.w0[twos]) == pytest.approx(2.0 / 3.0, abs=1e-5)
    assert float(sol0.v0[aa]) == pytest.approx(0.15, abs=1e-5)
    assert float(sol0.v0[twos]) == pytest.approx(0.15, abs=1e-5)
    assert float(sol0.v1[aks]) == pytest.approx(-0.15, abs=1e-5)

    # At spr=0.5 with constant leaf +0.15, p0 jamming 0.5x makes pot=2.0 -> p1 loses 0.30 < 0.50
    # fold, so unique Nash equilibrium is p0 always jams and p1 always calls -> exact EV +-0.30.
    sol_post = solve_preflop_end_pbs(
        0.5, r0, r1, net, num_flops=4, iters=32, bet_fractions=(0.33,), max_raises=1, seed=5
    )
    assert float(sol_post.v0[aa]) == pytest.approx(0.30, abs=5e-3)
    assert float(sol_post.v0[twos]) == pytest.approx(0.30, abs=5e-3)
    assert float(sol_post.v1[aks]) == pytest.approx(-0.30, abs=5e-3)

    # Degenerate zero-joint-mass fallback (identical single combo)
    single = torch.zeros(PREFLOP_COMBOS)
    single[0] = 1.0
    sol_deg = solve_preflop_end_pbs(0.0, single, single, net, num_flops=2, iters=4, seed=1)
    assert torch.allclose(sol_deg.w0, sol_deg.m0, atol=1e-6)

    with pytest.raises(ValueError):
        solve_preflop_end_pbs(1.0, r0[:10], r1, net)
    with pytest.raises(ValueError):
        solve_preflop_end_pbs(-1.0, r0, r1, net)


def test_generate_preflop_pbs_dataset_and_cli(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    net_path = export_flop_cfv_bin(_const_leaf_net(0.15), tmp_path / "flop.bin")
    out = tmp_path / "pf.npz"
    cmd = (
        f"generate-preflop-pbs --out {out} --flop-net {net_path} "
        "--samples 4 --num-flops 2 --iters 4 --all-in-frac 0.5 --seed 3 --device cpu"
    )
    cli_main(cmd.split())
    assert "Generated 4 Preflop-End PBSs" in capsys.readouterr().out
    data = np.load(out)
    assert data["spr"].shape == (4,)
    assert data["m0"].shape == (4, PREFLOP_CLASSES)
    assert data["v0"].shape == (4, PREFLOP_CLASSES)
    assert float(data["v0"].mean()) > 0.10
    assert float(data["v1"].mean()) < -0.10
    zs = (data["w0"] * data["v0"]).sum(axis=1) + (data["w1"] * data["v1"]).sum(axis=1)
    assert float(np.abs(zs).max()) < 1e-5

    with pytest.raises(ValueError):
        generate_preflop_pbs_dataset(tmp_path / "bad.npz", net_path, num_samples=0)
