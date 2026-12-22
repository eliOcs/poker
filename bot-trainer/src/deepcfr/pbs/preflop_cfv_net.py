"""Zero-sum-exact 169-class Preflop-End PBS counterfactual value network (`PCFV01`)."""

from __future__ import annotations

import struct
from dataclasses import dataclass
from pathlib import Path
from typing import override

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from .preflop_oracle import PREFLOP_CLASSES, PREFLOP_CTX_DIM, encode_preflop_spr_features

PREFLOP_CFV_MAGIC = b"PCFV01\x00\x00"


class PreflopCFVNet(nn.Module):
    """Compact 169-class residual MLP with exact blocker-weighted zero-sum projection."""

    def __init__(self, hidden_dim: int = 128) -> None:
        super().__init__()
        if hidden_dim < 16:
            raise ValueError(f"hidden_dim must be >= 16, got {hidden_dim}")
        self.hidden_dim = hidden_dim
        self.ctx_fc = nn.Linear(PREFLOP_CTX_DIM, hidden_dim)
        self.range_fc = nn.Linear(2 * PREFLOP_CLASSES, hidden_dim, bias=False)
        self.fc2 = nn.Linear(hidden_dim, hidden_dim)
        self.fc3 = nn.Linear(hidden_dim, hidden_dim)
        self.head = nn.Linear(hidden_dim, 2 * PREFLOP_CLASSES)

    @override
    def forward(
        self,
        ctx: torch.Tensor,
        m0: torch.Tensor,
        m1: torch.Tensor,
        w0: torch.Tensor | None = None,
        w1: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        h1 = F.relu(self.ctx_fc(ctx) + self.range_fc(torch.cat([m0, m1], dim=1)))
        h2 = F.relu(self.fc3(F.relu(self.fc2(h1))) + h1)
        out = self.head(h2)
        v0, v1 = out[:, :PREFLOP_CLASSES], out[:, PREFLOP_CLASSES:]
        ww0 = m0 if w0 is None else w0
        ww1 = m1 if w1 is None else w1
        inv0 = 1.0 / ww0.sum(dim=1, keepdim=True).clamp_min(1e-12)
        inv1 = 1.0 / ww1.sum(dim=1, keepdim=True).clamp_min(1e-12)
        shift = 0.5 * (
            (ww0 * inv0 * v0).sum(dim=1, keepdim=True) + (ww1 * inv1 * v1).sum(dim=1, keepdim=True)
        )
        return v0 - shift, v1 - shift


def _weights(model: PreflopCFVNet) -> tuple[torch.Tensor, ...]:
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


def export_preflop_cfv_bin(model: PreflopCFVNet, out_path: Path) -> Path:
    """Export 169-class Preflop CFV net to little-endian float32 `.bin` (`PCFV01`)."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    header = PREFLOP_CFV_MAGIC + struct.pack("<I", model.hidden_dim)
    payload = b"".join(
        t.detach().cpu().to(torch.float32).contiguous().numpy().tobytes() for t in _weights(model)
    )
    out_path.write_bytes(header + payload)
    return out_path


def load_preflop_cfv_bin(path: Path) -> PreflopCFVNet:
    """Load 169-class Preflop CFV net from `.bin` and validate `PCFV01` header and size."""
    raw = path.read_bytes()
    if len(raw) < 12 or raw[:8] != PREFLOP_CFV_MAGIC:
        raise ValueError(f"Invalid Preflop CFV binary header in {path}")
    (hidden_dim,) = struct.unpack("<I", raw[8:12])
    model = PreflopCFVNet(hidden_dim=int(hidden_dim))
    tensors = _weights(model)
    expected = 12 + sum(w.numel() * 4 for w in tensors)
    if len(raw) != expected:
        raise ValueError(f"Expected {expected} bytes in {path}, got {len(raw)}")
    off = 12
    with torch.no_grad():
        for w in tensors:
            arr = np.frombuffer(raw, dtype="<f4", count=w.numel(), offset=off).reshape(w.shape)
            w.copy_(torch.from_numpy(arr.copy()))
            off += w.numel() * 4
    return model


@dataclass(frozen=True, slots=True)
class PreflopCFVTrainResult:
    """Validation metrics and `.bin` path for a trained Preflop-End CFV network."""

    val_mae_pot: float
    val_root_mae_pot: float
    bin_path: Path


def _validate_preflop_dataset(data: np.lib.npyio.NpzFile) -> int:
    req = ("spr", "m0", "m1", "w0", "w1", "v0", "v1")
    missing = [k for k in req if k not in data]
    if missing:
        raise ValueError(f"Preflop dataset missing required keys: {missing}")
    n = int(data["spr"].shape[0])
    if n < 4 or data["spr"].ndim != 1:
        raise ValueError(f"Need at least 4 1D Preflop PBS samples, got {data['spr'].shape}")
    for k in req:
        if not bool(np.all(np.isfinite(data[k]))):
            raise ValueError(f"Preflop dataset array {k!r} contains non-finite values")
    if bool(np.any(data["spr"] < 0)):
        raise ValueError("Preflop dataset spr values must be non-negative")
    for k in ("m0", "m1", "w0", "w1", "v0", "v1"):
        if data[k].shape != (n, PREFLOP_CLASSES):
            raise ValueError(
                f"Preflop dataset array {k!r} has shape {data[k].shape}, expected {(n, PREFLOP_CLASSES)}"
            )
    for k in ("m0", "m1", "w0", "w1"):
        arr = data[k]
        if bool(np.any(arr < 0)) or not bool(np.all(arr.sum(axis=1) > 0)):
            raise ValueError(f"Preflop dataset array {k!r} must be non-negative with positive sums")
    return n


def train_preflop_cfv_model(
    dataset_path: Path,
    out_dir: Path,
    *,
    epochs: int = 80,
    batch_size: int = 128,
    lr: float = 2e-3,
    hidden_dim: int = 128,
    val_frac: float = 0.1,
    seed: int = 42,
    device: torch.device | None = None,
) -> PreflopCFVTrainResult:
    """Train a 169-class Preflop-End CFV network and export `preflop-cfv-net.bin`."""
    if epochs < 1 or not (0.0 < val_frac < 0.5):
        raise ValueError(f"Invalid epochs={epochs} or val_frac={val_frac}")
    dev = device if device is not None else torch.device("cpu")
    data = np.load(dataset_path)
    n = _validate_preflop_dataset(data)

    ctx = torch.from_numpy(encode_preflop_spr_features(data["spr"])).to(dev, dtype=torch.float32)
    m0 = torch.from_numpy(data["m0"]).to(dev, dtype=torch.float32)
    m1 = torch.from_numpy(data["m1"]).to(dev, dtype=torch.float32)
    w0 = torch.from_numpy(data["w0"]).to(dev, dtype=torch.float32)
    w1 = torch.from_numpy(data["w1"]).to(dev, dtype=torch.float32)
    v0 = torch.from_numpy(data["v0"]).to(dev, dtype=torch.float32)
    v1 = torch.from_numpy(data["v1"]).to(dev, dtype=torch.float32)

    perm = torch.randperm(n, generator=torch.Generator().manual_seed(seed)).to(dev)
    n_val = max(1, int(n * val_frac))
    va, tr = perm[:n_val], perm[n_val:]

    torch.manual_seed(seed)
    model = PreflopCFVNet(hidden_dim=hidden_dim).to(dev)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)
    gen = torch.Generator(device=dev).manual_seed(seed + 1)

    model.train()
    for _ in range(epochs):
        for bi in torch.randperm(tr.shape[0], device=dev, generator=gen).split(batch_size):
            idx = tr[bi]
            opt.zero_grad(set_to_none=True)
            p0, p1 = model(ctx[idx], m0[idx], m1[idx], w0[idx], w1[idx])
            lw0 = w0[idx] + 0.01 / PREFLOP_CLASSES
            lw1 = w1[idx] + 0.01 / PREFLOP_CLASSES
            l0 = (lw0 / lw0.sum(dim=1, keepdim=True)) * F.huber_loss(
                p0, v0[idx], reduction="none", delta=0.25
            )
            l1 = (lw1 / lw1.sum(dim=1, keepdim=True)) * F.huber_loss(
                p1, v1[idx], reduction="none", delta=0.25
            )
            gv_pred = (w0[idx] * p0).sum(dim=1)
            gv_true = (w0[idx] * v0[idx]).sum(dim=1)
            loss = (
                l0.sum(dim=1).mean()
                + l1.sum(dim=1).mean()
                + 0.5 * F.huber_loss(gv_pred, gv_true, delta=0.1)
            )
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
        sched.step()

    model.eval()
    with torch.no_grad():
        vp0, vp1 = model(ctx[va], m0[va], m1[va], w0[va], w1[va])
        val_mae = float(
            0.5
            * (
                (w0[va] * (vp0 - v0[va]).abs()).sum(dim=1).mean()
                + (w1[va] * (vp1 - v1[va]).abs()).sum(dim=1).mean()
            )
        )
        val_root = float(((w0[va] * (vp0 - v0[va])).sum(dim=1)).abs().mean())

    bin_path = export_preflop_cfv_bin(model, out_dir / "preflop-cfv-net.bin")
    return PreflopCFVTrainResult(val_mae, val_root, bin_path)
