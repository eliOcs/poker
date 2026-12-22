"""Tests for 169-class Preflop-End CFV network, PCFV01 binary I/O, and training."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    PREFLOP_CLASSES,
    PreflopCFVNet,
    encode_preflop_spr_features,
    export_preflop_cfv_bin,
    load_preflop_cfv_bin,
    train_preflop_cfv_model,
)


def test_preflop_cfv_net_zero_sum_and_bin_roundtrip(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        PreflopCFVNet(hidden_dim=8)

    torch.manual_seed(0)
    net = PreflopCFVNet(hidden_dim=32).eval()
    ctx = torch.from_numpy(encode_preflop_spr_features(np.array([0.0, 12.0], dtype=np.float32)))
    m0 = torch.softmax(torch.randn(2, PREFLOP_CLASSES), dim=1)
    m1 = torch.softmax(torch.randn(2, PREFLOP_CLASSES), dim=1)
    w0 = torch.softmax(torch.randn(2, PREFLOP_CLASSES), dim=1)
    w1 = torch.softmax(torch.randn(2, PREFLOP_CLASSES), dim=1)

    with torch.no_grad():
        v0, v1 = net(ctx, m0, m1, w0, w1)
        zs = (w0 * v0).sum(dim=1) + (w1 * v1).sum(dim=1)
        assert float(zs.abs().max()) < 1e-6

        v0_def, v1_def = net(ctx, m0, m1)
        assert float(((m0 * v0_def).sum(dim=1) + (m1 * v1_def).sum(dim=1)).abs().max()) < 1e-6

        bin_path = export_preflop_cfv_bin(net, tmp_path / "pf.bin")
        loaded = load_preflop_cfv_bin(bin_path).eval()
        lv0, lv1 = loaded(ctx, m0, m1, w0, w1)
        assert torch.allclose(v0, lv0, atol=1e-6) and torch.allclose(v1, lv1, atol=1e-6)

    bad_hdr = tmp_path / "bad_hdr.bin"
    bad_hdr.write_bytes(b"NOPE0000\x20\x00\x00\x00")
    with pytest.raises(ValueError, match="header"):
        load_preflop_cfv_bin(bad_hdr)

    bad_sz = tmp_path / "bad_sz.bin"
    bad_sz.write_bytes(bin_path.read_bytes()[:-4])
    with pytest.raises(ValueError, match="bytes"):
        load_preflop_cfv_bin(bad_sz)


def _write_synthetic_dataset(path: Path, n: int = 32) -> None:
    rng = np.random.default_rng(7)
    spr = np.exp(rng.uniform(np.log(0.2), np.log(50.0), size=n)).astype(np.float32)
    strength = np.linspace(-0.35, 0.35, PREFLOP_CLASSES, dtype=np.float32)
    m0 = rng.dirichlet(np.ones(PREFLOP_CLASSES), size=n).astype(np.float32)
    m1 = rng.dirichlet(np.ones(PREFLOP_CLASSES), size=n).astype(np.float32)
    w0, w1 = m0.copy(), m1.copy()
    # Non-trivial zero-sum targets driven by strength + SPR positional advantage.
    pos_edge = (0.08 * np.log1p(spr) / 4.6)[:, None]
    raw0 = strength[None, :] - pos_edge
    raw1 = strength[None, :] + pos_edge
    shift = 0.5 * ((w0 * raw0).sum(axis=1, keepdims=True) + (w1 * raw1).sum(axis=1, keepdims=True))
    np.savez_compressed(path, spr=spr, m0=m0, m1=m1, w0=w0, w1=w1, v0=raw0 - shift, v1=raw1 - shift)


def test_train_preflop_cfv_learns_and_validates(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ds = tmp_path / "pf.npz"
    _write_synthetic_dataset(ds, n=40)
    out_dir = tmp_path / "out"
    cmd = (
        f"train-preflop-cfv --dataset {ds} --out-dir {out_dir} "
        "--epochs 40 --batch-size 16 --hidden 32 --seed 42 --device cpu"
    )
    cli_main(cmd.split())
    assert "Trained Preflop CFV net" in capsys.readouterr().out

    # Verify trained model genuinely outperforms untrained initialization on the same targets.
    data = np.load(ds)
    ctx = torch.from_numpy(encode_preflop_spr_features(data["spr"]))
    m0, m1 = torch.from_numpy(data["m0"]), torch.from_numpy(data["m1"])
    w0, w1 = torch.from_numpy(data["w0"]), torch.from_numpy(data["w1"])
    v0, v1 = torch.from_numpy(data["v0"]), torch.from_numpy(data["v1"])
    torch.manual_seed(99)
    untrained = PreflopCFVNet(hidden_dim=32).eval()
    trained = load_preflop_cfv_bin(out_dir / "preflop-cfv-net.bin").eval()
    with torch.no_grad():
        u0, u1 = untrained(ctx, m0, m1, w0, w1)
        t0, t1 = trained(ctx, m0, m1, w0, w1)
        u_mae = float(
            0.5 * ((w0 * (u0 - v0).abs()).sum(1).mean() + (w1 * (u1 - v1).abs()).sum(1).mean())
        )
        t_mae = float(
            0.5 * ((w0 * (t0 - v0).abs()).sum(1).mean() + (w1 * (t1 - v1).abs()).sum(1).mean())
        )
    assert t_mae < 0.25 * u_mae

    with pytest.raises(ValueError, match="Invalid epochs"):
        train_preflop_cfv_model(ds, out_dir, epochs=0)

    # Validation error branches
    for name, overrides, match in [
        ("missing", {"drop": "v1"}, "missing"),
        ("short", {"spr": np.ones(2, dtype=np.float32)}, "at least 4"),
        ("nan", {"v0": np.full((4, PREFLOP_CLASSES), np.nan, dtype=np.float32)}, "non-finite"),
        ("neg_spr", {"spr": np.array([-1.0, 1.0, 2.0, 3.0], dtype=np.float32)}, "non-negative"),
        ("bad_shape", {"m0": np.ones((4, 10), dtype=np.float32)}, "shape"),
        ("zero_mass", {"w0": np.zeros((4, PREFLOP_CLASSES), dtype=np.float32)}, "positive sums"),
    ]:
        bad = {k: data[k][:4].copy() for k in ("spr", "m0", "m1", "w0", "w1", "v0", "v1")}
        if "drop" in overrides:
            del bad[str(overrides["drop"])]
        else:
            bad.update(overrides)
        p = tmp_path / f"{name}.npz"
        np.savez(p, **bad)
        with pytest.raises(ValueError, match=match):
            train_preflop_cfv_model(p, out_dir, epochs=1)
