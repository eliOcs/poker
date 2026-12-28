"""Zero-sum-exact Flop-End PBS counterfactual value networks, exported to Node as .bin."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch

from .flop_features import (
    FLOP_CLUSTERS,
    FLOP_COMBOS,
    extract_flop_combo_features,
    flop_valid_opp_mass,
)
from .turn_cfv_net import (
    EVEN_HAND_LOSS_WEIGHT,
    CFVTrainResult,
    ComboTrainNet,
    CompactTurnCFVNet,
    combo_train_inputs,
    dedup_combo_features,
    export_cfv_bin,
    fit_cfv_net,
    load_cfv_bin,
)
from .turn_features import encode_spr_features

FLOP_CFV_MAGIC = b"FCFV01\x00\x00"
FLOP_CFV_V2_MAGIC = b"FCFV02\x00\x00"


def export_flop_cfv_bin(model: CompactTurnCFVNet, out_path: Path) -> Path:
    """Export a Flop CFV net as `FCFV01` (cluster-only) or `FCFV02` (per-combo)."""
    return export_cfv_bin(model, out_path, FLOP_CFV_MAGIC, FLOP_CFV_V2_MAGIC)


def load_flop_cfv_bin(path: Path) -> CompactTurnCFVNet:
    """Load a `FCFV01` or `FCFV02` Flop CFV net."""
    return load_cfv_bin(path, FLOP_CFV_MAGIC, FLOP_CFV_V2_MAGIC)


def _validate_flop_values(data: np.lib.npyio.NpzFile) -> None:
    for k in ("board_feats", "spr", "r0", "r1", "cfv0", "cfv1", "m0", "m1", "v0", "v1"):
        if not bool(np.all(np.isfinite(data[k]))):
            raise ValueError(f"Flop dataset array {k!r} contains non-finite values")
    if bool(np.any(data["spr"] < 0)):
        raise ValueError("Flop dataset spr values must be non-negative")
    cl = data["clusters"]
    if int(cl.min()) < 0 or int(cl.max()) >= FLOP_CLUSTERS:
        raise ValueError("Flop dataset cluster IDs out of bounds")
    for k in ("r0", "r1", "m0", "m1"):
        arr = data[k]
        if bool(np.any(arr < 0)) or not bool(np.all(arr.sum(axis=1) > 0)):
            raise ValueError(f"Flop dataset array {k!r} must be non-negative with positive sums")


def _validate_flop_dataset(data: np.lib.npyio.NpzFile) -> int:
    req = ("board_feats", "spr", "clusters", "r0", "r1", "cfv0", "cfv1", "m0", "m1", "v0", "v1")
    missing = [k for k in ("boards", *req) if k not in data]
    if missing:
        raise ValueError(f"Flop dataset missing required keys: {missing}")
    n = int(data["spr"].shape[0])
    if n < 4 or data["spr"].ndim != 1:
        raise ValueError(f"Need at least 4 1D Flop PBS samples, got {data['spr'].shape}")
    expected = {
        "boards": (n, 3),
        "board_feats": (n, 8),
        "clusters": (n, FLOP_COMBOS),
        "r0": (n, FLOP_COMBOS),
        "r1": (n, FLOP_COMBOS),
        "cfv0": (n, FLOP_COMBOS),
        "cfv1": (n, FLOP_COMBOS),
        "m0": (n, FLOP_CLUSTERS),
        "m1": (n, FLOP_CLUSTERS),
        "v0": (n, FLOP_CLUSTERS),
        "v1": (n, FLOP_CLUSTERS),
    }
    for k, exp in expected.items():
        if data[k].shape != exp:
            raise ValueError(f"Flop dataset array {k!r} has shape {data[k].shape}, expected {exp}")
    _validate_flop_values(data)
    return n


def train_flop_cfv_model(
    dataset_path: Path,
    out_dir: Path,
    *,
    epochs: int = 50,
    batch_size: int = 128,
    lr: float = 2e-3,
    compact_hidden: int = 96,
    emb_dim: int = 0,
    val_frac: float = 0.1,
    seed: int = 42,
    device: torch.device | None = None,
) -> CFVTrainResult:
    """Train and export a Flop-End CFV net, per-combo when emb_dim > 0."""
    if epochs < 1 or not (0.0 < val_frac < 0.5):
        raise ValueError(f"Invalid epochs={epochs} or val_frac={val_frac}")
    dev = device if device is not None else torch.device("cpu")
    data = np.load(dataset_path)
    n = _validate_flop_dataset(data)

    ctx = torch.from_numpy(
        np.concatenate([data["board_feats"], encode_spr_features(data["spr"])], axis=1)
    ).to(dev, dtype=torch.float32)
    m0 = torch.from_numpy(data["m0"]).to(dev, dtype=torch.float32)
    m1 = torch.from_numpy(data["m1"]).to(dev, dtype=torch.float32)
    v0 = torch.from_numpy(data["v0"]).to(dev, dtype=torch.float32)
    v1 = torch.from_numpy(data["v1"]).to(dev, dtype=torch.float32)
    r0 = torch.from_numpy(data["r0"]).to(dev, dtype=torch.float32)
    r1 = torch.from_numpy(data["r1"]).to(dev, dtype=torch.float32)
    cfv0 = torch.from_numpy(data["cfv0"]).to(dev, dtype=torch.float32)
    cfv1 = torch.from_numpy(data["cfv1"]).to(dev, dtype=torch.float32)
    cl = torch.from_numpy(data["clusters"].astype(np.int64)).to(dev)

    vo1, vo0 = flop_valid_opp_mass(r1), flop_valid_opp_mass(r0)
    cw0 = torch.zeros((n, FLOP_CLUSTERS), dtype=torch.float32, device=dev)
    cw1 = torch.zeros_like(cw0)
    cw0.scatter_add_(1, cl, r0 * vo1)
    cw1.scatter_add_(1, cl, r1 * vo0)
    ev0 = torch.where(vo1 > 1e-12, cfv0 / vo1.clamp_min(1e-12), torch.zeros_like(cfv0))
    ev1 = torch.where(vo0 > 1e-12, cfv1 / vo0.clamp_min(1e-12), torch.zeros_like(cfv1))

    n_val = max(1, round(n * val_frac))
    perm = np.random.default_rng(seed).permutation(n)
    va, tr = torch.as_tensor(perm[:n_val], device=dev), torch.as_tensor(perm[n_val:], device=dev)

    torch.manual_seed(seed)
    compact = CompactTurnCFVNet(hidden_dim=compact_hidden, emb_dim=emb_dim).to(dev)
    model, inputs, targets, bonus = compact, (ctx, m0, m1, cw0, cw1), (v0, v1), 0.02
    if emb_dim > 0:
        uniq_feats, b_idx = dedup_combo_features(data["boards"], extract_flop_combo_features)
        inputs = combo_train_inputs((ctx, m0, m1, cl), (r0, r1), (r0 * vo1, r1 * vo0), b_idx)
        model, targets, bonus = (
            ComboTrainNet(compact, torch.from_numpy(uniq_feats).to(dev)),
            (ev0, ev1),
            EVEN_HAND_LOSS_WEIGHT / FLOP_COMBOS,
        )
    fit_cfv_net(
        model,
        tuple(t[tr] for t in inputs),
        (targets[0][tr], targets[1][tr]),
        epochs=epochs,
        batch_size=batch_size,
        lr=lr,
        active_bonus=bonus,
        seed=seed,
    )

    with torch.no_grad():
        cp0, cp1 = model(*(t[va] for t in inputs))
        if emb_dim == 0:
            cp0, cp1 = cp0.gather(1, cl[va]), cp1.gather(1, cl[va])
        c0, c1 = cp0 * vo1[va], cp1 * vo0[va]
        compact_mae = float(
            0.5
            * (
                (r0[va] * (c0 - cfv0[va]).abs()).sum(dim=1)
                + (r1[va] * (c1 - cfv1[va]).abs()).sum(dim=1)
            ).mean()
        )

    out_dir.mkdir(parents=True, exist_ok=True)
    bin_path = export_flop_cfv_bin(compact, out_dir / "flop-cfv-net.bin")
    return CFVTrainResult(compact_mae, bin_path)
