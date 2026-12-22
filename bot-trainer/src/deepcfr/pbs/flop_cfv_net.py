"""Zero-sum-exact Flop-End PBS counterfactual value networks (compact Node .bin + full GPU)."""

from __future__ import annotations

import struct
from dataclasses import dataclass
from pathlib import Path
from typing import override

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from .flop_features import FLOP_CLUSTERS, FLOP_COMBOS, FLOP_CTX_DIM, flop_valid_opp_mass
from .turn_cfv_net import CompactTurnCFVNet
from .turn_features import encode_spr_features

FLOP_CFV_MAGIC = b"FCFV01\x00\x00"


def _zero_sum_shift(
    v0: torch.Tensor, v1: torch.Tensor, w0: torch.Tensor, w1: torch.Tensor
) -> tuple[torch.Tensor, torch.Tensor]:
    inv0 = 1.0 / w0.sum(dim=1, keepdim=True).clamp_min(1e-12)
    inv1 = 1.0 / w1.sum(dim=1, keepdim=True).clamp_min(1e-12)
    shift = 0.5 * (
        (w0 * inv0 * v0).sum(dim=1, keepdim=True) + (w1 * inv1 * v1).sum(dim=1, keepdim=True)
    )
    return v0 - shift, v1 - shift


class FullFlopCFVNet(nn.Module):
    """Combo-equivariant 1,176-combo GPU Flop-End CFV net for Preflop solving and ReBeL."""

    def __init__(self, hidden_dim: int = 256) -> None:
        super().__init__()
        if hidden_dim < 16:
            raise ValueError(f"hidden_dim must be >= 16, got {hidden_dim}")
        self.hidden_dim = hidden_dim
        self.pbs_in = nn.Linear(FLOP_CTX_DIM + 2 * FLOP_CLUSTERS, hidden_dim)
        self.pbs_b1 = nn.Linear(hidden_dim, hidden_dim)
        self.pbs_b2 = nn.Linear(hidden_dim, hidden_dim)
        self.cl_emb = nn.Embedding(FLOP_CLUSTERS, 32)
        self.combo_fc = nn.Linear(34, hidden_dim, bias=False)
        self.combo_out = nn.Linear(hidden_dim, 2)

    @override
    def forward(
        self,
        ctx: torch.Tensor,
        r0: torch.Tensor,
        r1: torch.Tensor,
        clusters: torch.Tensor,
        v_opp1: torch.Tensor | None = None,
        v_opp0: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        bsz = ctx.shape[0]
        m0 = torch.zeros((bsz, FLOP_CLUSTERS), dtype=r0.dtype, device=r0.device)
        m1 = torch.zeros_like(m0)
        m0.scatter_add_(1, clusters, r0)
        m1.scatter_add_(1, clusters, r1)
        h_pbs = F.silu(self.pbs_in(torch.cat([ctx, m0, m1], dim=1)))
        h_pbs = F.silu(self.pbs_b2(F.silu(self.pbs_b1(h_pbs))) + h_pbs)
        c_feat = torch.cat(
            [
                self.cl_emb(clusters),
                torch.log1p(r0 * FLOP_COMBOS).unsqueeze(-1),
                torch.log1p(r1 * FLOP_COMBOS).unsqueeze(-1),
            ],
            dim=-1,
        )
        raw = self.combo_out(F.silu(h_pbs[:, None, :] + self.combo_fc(c_feat)))
        vo1 = flop_valid_opp_mass(r1) if v_opp1 is None else v_opp1
        vo0 = flop_valid_opp_mass(r0) if v_opp0 is None else v_opp0
        return _zero_sum_shift(raw[:, :, 0], raw[:, :, 1], r0 * vo1, r1 * vo0)


def _flop_compact_weights(model: CompactTurnCFVNet) -> tuple[torch.Tensor, ...]:
    return (
        model.ctx_fc.weight,
        model.ctx_fc.bias,
        model.range_fc.weight,
        model.fc2.weight,
        model.fc2.bias,
        model.fc3.weight,
        model.fc3.bias,
        model.head.weight,
        model.head.bias,
    )


def export_flop_cfv_bin(model: CompactTurnCFVNet, out_path: Path) -> Path:
    """Export compact 64-cluster Flop CFV net to little-endian float32 `.bin` (`FCFV01`)."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    header = FLOP_CFV_MAGIC + struct.pack("<I", model.hidden_dim)
    payload = b"".join(
        t.detach().cpu().to(torch.float32).contiguous().numpy().tobytes()
        for t in _flop_compact_weights(model)
    )
    out_path.write_bytes(header + payload)
    return out_path


def load_flop_cfv_bin(path: Path) -> CompactTurnCFVNet:
    """Load compact 64-cluster Flop CFV net from `.bin` and validate `FCFV01` header & size."""
    raw = path.read_bytes()
    if len(raw) < 12 or raw[:8] != FLOP_CFV_MAGIC:
        raise ValueError(f"Invalid Flop CFV binary header in {path}")
    (hidden_dim,) = struct.unpack("<I", raw[8:12])
    model = CompactTurnCFVNet(hidden_dim=int(hidden_dim))
    weights = _flop_compact_weights(model)
    expected = 12 + sum(w.numel() * 4 for w in weights)
    if len(raw) != expected:
        raise ValueError(f"Expected {expected} bytes in {path}, got {len(raw)}")
    off = 12
    with torch.no_grad():
        for w in weights:
            arr = np.frombuffer(raw, dtype="<f4", count=w.numel(), offset=off).reshape(w.shape)
            w.copy_(torch.from_numpy(arr.copy()))
            off += w.numel() * 4
    return model


@dataclass(frozen=True, slots=True)
class FlopCFVTrainResult:
    """Validation metrics and artifact paths for trained Flop-End CFV networks."""

    compact_val_mae_pot: float
    full_val_mae_pot: float
    compact_bin_path: Path
    full_ckpt_path: Path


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
    missing = [k for k in req if k not in data]
    if missing:
        raise ValueError(f"Flop dataset missing required keys: {missing}")
    n = int(data["spr"].shape[0])
    if n < 4 or data["spr"].ndim != 1:
        raise ValueError(f"Need at least 4 1D Flop PBS samples, got {data['spr'].shape}")
    expected = {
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


def _fit_flop_net(
    model: nn.Module,
    inputs: tuple[torch.Tensor, ...],
    targets: tuple[torch.Tensor, torch.Tensor],
    *,
    epochs: int,
    batch_size: int,
    lr: float,
    bonus: float,
    seed: int,
) -> None:
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(epochs, 1))
    n = inputs[0].shape[0]
    gen = torch.Generator(device=inputs[0].device).manual_seed(seed)
    model.train()
    for _ in range(epochs):
        for idx in torch.randperm(n, device=inputs[0].device, generator=gen).split(batch_size):
            opt.zero_grad(set_to_none=True)
            p0, p1 = model(*(t[idx] for t in inputs))
            w0 = inputs[1][idx] + bonus * (inputs[1][idx] > 0).to(inputs[1].dtype)
            w1 = inputs[2][idx] + bonus * (inputs[2][idx] > 0).to(inputs[2].dtype)
            l0 = (w0 / w0.sum(dim=1, keepdim=True).clamp_min(1e-12)) * F.huber_loss(
                p0, targets[0][idx], reduction="none", delta=0.25
            )
            l1 = (w1 / w1.sum(dim=1, keepdim=True).clamp_min(1e-12)) * F.huber_loss(
                p1, targets[1][idx], reduction="none", delta=0.25
            )
            (l0.sum(dim=1).mean() + l1.sum(dim=1).mean()).backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
        sched.step()
    model.eval()


def train_flop_cfv_models(
    dataset_path: Path,
    out_dir: Path,
    *,
    epochs: int = 50,
    batch_size: int = 128,
    lr: float = 2e-3,
    compact_hidden: int = 96,
    full_hidden: int = 256,
    val_frac: float = 0.1,
    seed: int = 42,
    device: torch.device | None = None,
) -> FlopCFVTrainResult:
    """Train both Compact (Node `FCFV01` `.bin`) and Full (GPU `.pt`) Flop-End CFV networks."""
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
    compact = CompactTurnCFVNet(hidden_dim=compact_hidden).to(dev)
    _fit_flop_net(
        compact,
        (ctx[tr], m0[tr], m1[tr], cw0[tr], cw1[tr]),
        (v0[tr], v1[tr]),
        epochs=epochs,
        batch_size=batch_size,
        lr=lr,
        bonus=0.02,
        seed=seed,
    )
    full = FullFlopCFVNet(hidden_dim=full_hidden).to(dev)
    _fit_flop_net(
        full,
        (ctx[tr], r0[tr], r1[tr], cl[tr], vo1[tr], vo0[tr]),
        (ev0[tr], ev1[tr]),
        epochs=epochs,
        batch_size=batch_size,
        lr=lr,
        bonus=0.05 / FLOP_COMBOS,
        seed=seed + 1,
    )

    with torch.no_grad():
        cp0, cp1 = compact(ctx[va], m0[va], m1[va], cw0[va], cw1[va])
        c0, c1 = cp0.gather(1, cl[va]) * vo1[va], cp1.gather(1, cl[va]) * vo0[va]
        compact_mae = float(
            0.5
            * (
                (r0[va] * (c0 - cfv0[va]).abs()).sum(dim=1)
                + (r1[va] * (c1 - cfv1[va]).abs()).sum(dim=1)
            ).mean()
        )
        fp0, fp1 = full(ctx[va], r0[va], r1[va], cl[va], vo1[va], vo0[va])
        f0, f1 = fp0 * vo1[va], fp1 * vo0[va]
        full_mae = float(
            0.5
            * (
                (r0[va] * (f0 - cfv0[va]).abs()).sum(dim=1)
                + (r1[va] * (f1 - cfv1[va]).abs()).sum(dim=1)
            ).mean()
        )

    out_dir.mkdir(parents=True, exist_ok=True)
    bin_path = export_flop_cfv_bin(compact, out_dir / "flop-cfv-net.bin")
    ckpt_path = out_dir / "full-flop-cfv.pt"
    torch.save({"hidden_dim": full_hidden, "state_dict": full.cpu().state_dict()}, ckpt_path)
    return FlopCFVTrainResult(compact_mae, full_mae, bin_path, ckpt_path)
