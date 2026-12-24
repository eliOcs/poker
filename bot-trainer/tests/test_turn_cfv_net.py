"""Behavioral tests for Compact & Full Turn-End PBS CFV networks, binary export, and training."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    TURN_CLUSTERS,
    TURN_COMBOS,
    TURN_CTX_DIM,
    CompactTurnCFVNet,
    FullTurnCFVNet,
    encode_spr_features,
    export_turn_cfv_bin,
    generate_turn_pbs_dataset,
    load_turn_cfv_bin,
    train_turn_cfv_models,
    turn_valid_opp_mass,
)


def test_turn_cfv_nets_zero_sum_and_bin_roundtrip(tmp_path: Path) -> None:
    torch.manual_seed(7)
    ctx = torch.randn(4, TURN_CTX_DIM)
    m0 = torch.softmax(torch.randn(4, TURN_CLUSTERS), dim=1)
    m1 = torch.softmax(torch.randn(4, TURN_CLUSTERS), dim=1)

    compact = CompactTurnCFVNet(hidden_dim=16).eval()
    v0, v1 = compact(ctx, m0, m1)
    assert torch.allclose((m0 * v0).sum(dim=1) + (m1 * v1).sum(dim=1), torch.zeros(4), atol=1e-5)

    bin_path = export_turn_cfv_bin(compact, tmp_path / "turn-cfv-net.bin")
    reloaded = load_turn_cfv_bin(bin_path).eval()
    rv0, rv1 = reloaded(ctx, m0, m1)
    assert torch.allclose(v0, rv0, atol=1e-7) and torch.allclose(v1, rv1, atol=1e-7)

    r0 = torch.softmax(torch.randn(4, TURN_COMBOS), dim=1)
    r1 = torch.softmax(torch.randn(4, TURN_COMBOS), dim=1)
    cl = torch.randint(0, TURN_CLUSTERS, (4, TURN_COMBOS))
    vo1, vo0 = turn_valid_opp_mass(r1), turn_valid_opp_mass(r0)
    full = FullTurnCFVNet(hidden_dim=32).eval()
    f0, f1 = full(ctx, r0, r1, cl)
    # Exact zero-sum on reconstructed blocker-weighted combo CFVs.
    assert torch.allclose(
        (r0 * f0 * vo1).sum(dim=1) + (r1 * f1 * vo0).sum(dim=1), torch.zeros(4), atol=1e-5
    )

    bad_hdr = tmp_path / "bad_hdr.bin"
    bad_hdr.write_bytes(b"NOPE")
    bad_len = tmp_path / "bad_len.bin"
    bad_len.write_bytes(bin_path.read_bytes()[:-4])
    for msg, fn in (
        ("hidden_dim", lambda: CompactTurnCFVNet(hidden_dim=4)),
        ("hidden_dim", lambda: FullTurnCFVNet(hidden_dim=8)),
        ("header", lambda: load_turn_cfv_bin(bad_hdr)),
        ("Expected", lambda: load_turn_cfv_bin(bad_len)),
    ):
        with pytest.raises(ValueError, match=msg):
            fn()


def test_train_turn_cfv_cli_convergence_and_artifacts(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ds_path = generate_turn_pbs_dataset(
        tmp_path / "ds.npz", num_samples=8, iters=8, seed=19, device=torch.device("cpu")
    )
    out_dir = tmp_path / "cfv_out"
    cmd = (
        f"train-turn-cfv --dataset {ds_path} --out-dir {out_dir} --epochs 25 "
        f"--batch-size 4 --compact-hidden 24 --full-hidden 32 --seed 19 --device cpu"
    ).split()
    cli_main(cmd)
    out = capsys.readouterr().out
    assert "Trained Turn CFV nets" in out and "compact_val_mae=" in out

    # Verify exported .bin and .pt reload cleanly and beat an all-zero predictor on the dataset.
    data = np.load(ds_path)
    ctx = torch.from_numpy(
        np.concatenate([data["board_feats"], encode_spr_features(data["spr"])], axis=1)
    ).to(dtype=torch.float32)
    m0, m1 = torch.from_numpy(data["m0"]), torch.from_numpy(data["m1"])
    v0, v1 = torch.from_numpy(data["v0"]), torch.from_numpy(data["v1"])
    r0, r1 = torch.from_numpy(data["r0"]), torch.from_numpy(data["r1"])
    cl_t = torch.from_numpy(data["clusters"].astype(np.int64))
    cfv0, cfv1 = torch.from_numpy(data["cfv0"]), torch.from_numpy(data["cfv1"])
    vo1, vo0 = turn_valid_opp_mass(r1), turn_valid_opp_mass(r0)
    cw0 = torch.zeros_like(m0).scatter_add_(1, cl_t, r0 * vo1)
    cw1 = torch.zeros_like(m1).scatter_add_(1, cl_t, r1 * vo0)

    compact = load_turn_cfv_bin(out_dir / "turn-cfv-net.bin").eval()
    with torch.no_grad():
        p0, p1 = compact(ctx, m0, m1, cw0, cw1)
    c_cfv0, c_cfv1 = p0.gather(1, cl_t) * vo1, p1.gather(1, cl_t) * vo0
    assert torch.allclose(
        (r0 * c_cfv0).sum(1) + (r1 * c_cfv1).sum(1), torch.zeros(len(r0)), atol=1e-5
    )
    pred_mae = float(0.5 * ((m0 * (p0 - v0).abs()).sum(1) + (m1 * (p1 - v1).abs()).sum(1)).mean())
    zero_mae = float(0.5 * ((m0 * v0.abs()).sum(1) + (m1 * v1.abs()).sum(1)).mean())
    assert pred_mae < 0.6 * zero_mae

    ckpt = torch.load(out_dir / "full-turn-cfv.pt", map_location="cpu", weights_only=True)
    full = FullTurnCFVNet(hidden_dim=int(ckpt["hidden_dim"])).eval()
    full.load_state_dict(ckpt["state_dict"])
    with torch.no_grad():
        fp0, fp1 = full(ctx, r0, r1, cl_t, vo1, vo0)
    assert torch.allclose(
        (r0 * fp0 * vo1).sum(1) + (r1 * fp1 * vo0).sum(1), torch.zeros(len(r0)), atol=1e-5
    )
    f_mae = float(
        0.5
        * ((r0 * (fp0 * vo1 - cfv0).abs()).sum(1) + (r1 * (fp1 * vo0 - cfv1).abs()).sum(1)).mean()
    )
    f_zero = float(0.5 * ((r0 * cfv0.abs()).sum(1) + (r1 * cfv1.abs()).sum(1)).mean())
    assert f_mae < 0.6 * f_zero

    tiny_ds = generate_turn_pbs_dataset(
        tmp_path / "tiny.npz", num_samples=2, iters=4, seed=1, device=torch.device("cpu")
    )
    base_d = {k: data[k].copy() for k in data.files}

    def _save_bad(name: str, mutate: dict[str, np.ndarray] | None = None, drop: str = "") -> Path:
        d = {k: v.copy() for k, v in base_d.items() if k != drop}
        if mutate:
            d.update(mutate)
        p = tmp_path / f"{name}.npz"
        np.savez(p, **d)  # type: ignore[arg-type]
        return p

    for msg, fn in (
        ("Invalid epochs", lambda: train_turn_cfv_models(ds_path, out_dir, epochs=0)),
        ("Invalid epochs", lambda: train_turn_cfv_models(ds_path, out_dir, val_frac=0.6)),
        ("at least 4", lambda: train_turn_cfv_models(tiny_ds, out_dir, epochs=1)),
        ("missing", lambda: train_turn_cfv_models(_save_bad("miss", drop="v1"), out_dir, epochs=1)),
        (
            "shape",
            lambda: train_turn_cfv_models(
                _save_bad("shape", {"v0": np.zeros((8, 3), dtype=np.float32)}), out_dir, epochs=1
            ),
        ),
        (
            "non-finite",
            lambda: train_turn_cfv_models(
                _save_bad("nan", {"cfv0": np.full_like(base_d["cfv0"], np.nan)}), out_dir, epochs=1
            ),
        ),
        (
            "spr values must be non-negative",
            lambda: train_turn_cfv_models(
                _save_bad("spr", {"spr": -base_d["spr"]}), out_dir, epochs=1
            ),
        ),
        (
            "out of bounds",
            lambda: train_turn_cfv_models(
                _save_bad("cl", {"clusters": np.full_like(base_d["clusters"], 99)}),
                out_dir,
                epochs=1,
            ),
        ),
        (
            "probability",
            lambda: train_turn_cfv_models(
                _save_bad("neg", {"r0": -np.ones_like(base_d["r0"])}), out_dir, epochs=1
            ),
        ),
    ):
        with pytest.raises(ValueError, match=msg):
            fn()
