"""Tests for zero-sum Flop-End CFV networks, binary export, and dataset trainer."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    FLOP_CLUSTERS,
    FLOP_COMBOS,
    FLOP_CTX_DIM,
    CompactTurnCFVNet,
    FullFlopCFVNet,
    export_flop_cfv_bin,
    export_turn_cfv_bin,
    flop_valid_opp_mass,
    generate_flop_pbs_dataset,
    load_flop_cfv_bin,
    train_flop_cfv_models,
)


def test_full_flop_cfv_net_zero_sum_and_bin_roundtrip(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="hidden_dim"):
        FullFlopCFVNet(hidden_dim=8)

    torch.manual_seed(3)
    full = FullFlopCFVNet(hidden_dim=32).eval()
    ctx = torch.randn((3, FLOP_CTX_DIM))
    r0 = torch.softmax(torch.randn((3, FLOP_COMBOS)), dim=1)
    r1 = torch.softmax(torch.randn((3, FLOP_COMBOS)), dim=1)
    cl = torch.randint(0, FLOP_CLUSTERS, (3, FLOP_COMBOS))
    with torch.no_grad():
        v0, v1 = full(ctx, r0, r1, cl)
        vo1, vo0 = flop_valid_opp_mass(r1), flop_valid_opp_mass(r0)
        zs = ((r0 * v0 * vo1).sum(dim=1) + (r1 * v1 * vo0).sum(dim=1)).abs()
        assert float(zs.max()) < 1e-5

        compact = CompactTurnCFVNet(hidden_dim=16).eval()
        bin_path = export_flop_cfv_bin(compact, tmp_path / "flop.bin")
        loaded = load_flop_cfv_bin(bin_path).eval()
        m0 = torch.softmax(torch.randn((2, FLOP_CLUSTERS)), dim=1)
        m1 = torch.softmax(torch.randn((2, FLOP_CLUSTERS)), dim=1)
        a0, a1 = compact(ctx[:2], m0, m1)
        b0, b1 = loaded(ctx[:2], m0, m1)
        assert torch.allclose(a0, b0, atol=1e-6) and torch.allclose(a1, b1, atol=1e-6)

    turn_bin = export_turn_cfv_bin(compact, tmp_path / "turn.bin")
    with pytest.raises(ValueError, match="header"):
        load_flop_cfv_bin(turn_bin)
    trunc = tmp_path / "trunc.bin"
    trunc.write_bytes(bin_path.read_bytes()[:-4])
    with pytest.raises(ValueError, match="Expected"):
        load_flop_cfv_bin(trunc)


def test_train_flop_cfv_validation_and_cli(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    turn_net = export_turn_cfv_bin(CompactTurnCFVNet(hidden_dim=8), tmp_path / "turn.bin")
    ds_path = generate_flop_pbs_dataset(
        tmp_path / "flop_ds.npz", turn_net, num_samples=6, iters=3, all_in_frac=0.4, seed=9
    )
    with pytest.raises(ValueError, match="Invalid epochs"):
        train_flop_cfv_models(ds_path, tmp_path / "out", epochs=0)

    base = dict(np.load(ds_path))

    def _check_bad(mut: dict[str, np.ndarray], match: str) -> None:
        bad_path = tmp_path / "bad.npz"
        np.savez(bad_path, **mut)
        with pytest.raises(ValueError, match=match):
            train_flop_cfv_models(bad_path, tmp_path / "bad_out", epochs=1)

    _check_bad({k: v for k, v in base.items() if k != "v1"}, "missing")
    _check_bad({k: v[:2] for k, v in base.items()}, "at least 4")
    _check_bad({**base, "board_feats": base["board_feats"][:, :4]}, "shape")
    bad_nan = base["v0"].copy()
    bad_nan[0, 0] = np.nan
    _check_bad({**base, "v0": bad_nan}, "non-finite")
    _check_bad({**base, "spr": np.full_like(base["spr"], -1.0)}, "non-negative")
    bad_cl = base["clusters"].copy()
    bad_cl[0, 0] = FLOP_CLUSTERS
    _check_bad({**base, "clusters": bad_cl}, "out of bounds")
    bad_r0 = base["r0"].copy()
    bad_r0[0] = 0.0
    _check_bad({**base, "r0": bad_r0}, "positive sums")

    # Verify both exported models actually learn a strong deterministic signal (error drops sharply).
    n_det = 12
    const_net = CompactTurnCFVNet(hidden_dim=8).eval()
    with torch.no_grad():
        for p in const_net.parameters():
            p.zero_()
        const_net.head.bias[:FLOP_CLUSTERS].fill_(0.4)
        const_net.head.bias[FLOP_CLUSTERS:].fill_(-0.4)
    const_bin = export_turn_cfv_bin(const_net, tmp_path / "const_turn.bin")
    det_ds = generate_flop_pbs_dataset(
        tmp_path / "det_flop.npz", const_bin, num_samples=n_det, iters=2, all_in_frac=0.5, seed=7
    )
    res_init = train_flop_cfv_models(
        det_ds,
        tmp_path / "t1",
        epochs=1,
        batch_size=6,
        lr=5e-3,
        compact_hidden=16,
        full_hidden=32,
        emb_dim=16,
    )
    res_fit = train_flop_cfv_models(
        det_ds,
        tmp_path / "t40",
        epochs=50,
        batch_size=6,
        lr=5e-3,
        compact_hidden=16,
        full_hidden=32,
        emb_dim=16,
    )
    assert res_fit.compact_val_mae_pot < res_init.compact_val_mae_pot * 0.5
    assert res_fit.full_val_mae_pot < res_init.full_val_mae_pot * 0.5

    out_dir = tmp_path / "trained"
    cmd = (
        f"train-flop-cfv --dataset {det_ds} --out-dir {out_dir} "
        "--epochs 3 --batch-size 4 --compact-hidden 16 --full-hidden 32 --device cpu"
    )
    cli_main(cmd.split())
    assert "Trained Flop CFV nets" in capsys.readouterr().out
    default_net = load_flop_cfv_bin(out_dir / "flop-cfv-net.bin")
    assert (default_net.hidden_dim, default_net.emb_dim) == (16, 0)
    ckpt = torch.load(out_dir / "full-flop-cfv.pt", map_location="cpu", weights_only=True)
    assert ckpt["hidden_dim"] == 32
