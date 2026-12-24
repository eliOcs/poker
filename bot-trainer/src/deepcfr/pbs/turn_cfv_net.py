"""Zero-sum-exact Turn-End PBS counterfactual value networks (compact Node .bin + full GPU)."""

from __future__ import annotations

import math
import struct
from dataclasses import dataclass
from pathlib import Path
from typing import override

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from .turn_features import (
    COMBO_DYN_BLOCKER_DIM,
    COMBO_STATIC_FEAT_DIM,
    TURN_CLUSTERS,
    TURN_COMBOS,
    TURN_CTX_DIM,
    encode_spr_features,
    extract_turn_combo_features,
    street_pair_tables,
    turn_valid_opp_mass,
)

TURN_CFV_MAGIC = b"TCFV01\x00\x00"
TURN_CFV_V2_MAGIC = b"TCFV02\x00\x00"
_BOARD_FEAT_DIM = 8


def _project_zero_sum(
    v0: torch.Tensor, v1: torch.Tensor, w0: torch.Tensor, w1: torch.Tensor
) -> tuple[torch.Tensor, torch.Tensor]:
    """Shift (v0, v1) by a shared scalar so <w0, v0> + <w1, v1> == 0 identically."""
    s0 = w0.sum(dim=1, keepdim=True).clamp_min(1e-12)
    s1 = w1.sum(dim=1, keepdim=True).clamp_min(1e-12)
    delta = 0.5 * (
        ((w0 / s0) * v0).sum(dim=1, keepdim=True) + ((w1 / s1) * v1).sum(dim=1, keepdim=True)
    )
    return v0 - delta, v1 - delta


def blocked_mass(
    x: torch.Tensor, cc: torch.Tensor, ti: torch.Tensor, tj: torch.Tensor
) -> torch.Tensor:
    """Total of x [B, N] over the opponent combos that share a card with each combo."""
    card_sum = x[:, cc].sum(dim=-1)
    return card_sum[:, ti] + card_sum[:, tj] - x


class CompactTurnCFVNet(nn.Module):
    """Fast 64-cluster CFV net for Node.js inference, with a per-combo head when emb_dim > 0."""

    def __init__(self, hidden_dim: int = 96, emb_dim: int = 0, enc_hidden: int = 64) -> None:
        super().__init__()
        if hidden_dim < 8 or emb_dim < 0 or enc_hidden < 1:
            raise ValueError(f"Invalid {hidden_dim=} (min 8), {emb_dim=} or {enc_hidden=}")
        self.hidden_dim, self.emb_dim, self.enc_hidden = hidden_dim, emb_dim, enc_hidden
        self.ctx_fc = nn.Linear(TURN_CTX_DIM, hidden_dim, bias=True)
        self.range_fc = nn.Linear(2 * TURN_CLUSTERS, hidden_dim, bias=False)
        self.fc2 = nn.Linear(hidden_dim, hidden_dim, bias=True)
        self.fc3 = nn.Linear(hidden_dim, hidden_dim, bias=True)
        self.head = nn.Linear(hidden_dim, 2 * TURN_CLUSTERS, bias=True)
        if emb_dim > 0:
            self.head_w = nn.Linear(hidden_dim, 2 * (emb_dim + COMBO_DYN_BLOCKER_DIM))
            self.c_enc1 = nn.Linear(COMBO_STATIC_FEAT_DIM + _BOARD_FEAT_DIM, enc_hidden)
            self.c_enc2 = nn.Linear(enc_hidden, emb_dim)

    def _trunk(self, ctx: torch.Tensor, m0: torch.Tensor, m1: torch.Tensor) -> torch.Tensor:
        h0 = F.relu(self.ctx_fc(ctx) + self.range_fc(torch.cat([m0, m1], dim=1)))
        return F.relu(self.fc3(F.relu(self.fc2(h0))) + h0)

    @override
    def forward(
        self,
        ctx: torch.Tensor,
        m0: torch.Tensor,
        m1: torch.Tensor,
        proj_w0: torch.Tensor | None = None,
        proj_w1: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        if self.emb_dim > 0:
            raise ValueError("A per-combo CFV net needs combo embeddings: call eval_combos")
        raw = self.head(self._trunk(ctx, m0, m1))
        w0 = m0 if proj_w0 is None else proj_w0
        w1 = m1 if proj_w1 is None else proj_w1
        return _project_zero_sum(raw[:, :TURN_CLUSTERS], raw[:, TURN_CLUSTERS:], w0, w1)

    def encode_board_combos(
        self, combo_feats: torch.Tensor, board_feats: torch.Tensor
    ) -> torch.Tensor:
        """Range-independent combo embeddings [B, N, emb_dim], reusable across DCFR+ iterations."""
        bf = board_feats[:, None, :].expand(-1, combo_feats.shape[1], -1)
        return self.c_enc2(F.relu(self.c_enc1(torch.cat([combo_feats, bf], dim=-1))))

    def eval_combos(
        self,
        ctx: torch.Tensor,
        m0: torch.Tensor,
        m1: torch.Tensor,
        clusters: torch.Tensor,
        combo_emb: torch.Tensor,
        r0: torch.Tensor,
        r1: torch.Tensor,
        w0: torch.Tensor,
        w1: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        """Per-combo EVs [B, N] for reaches summing to 1, exactly zero-sum under (w0, w1)."""
        h1 = self._trunk(ctx, m0, m1)
        pairs = street_pair_tables(math.isqrt(2 * clusters.shape[1]) + 1, clusters.device)

        def combo_values(
            cluster_vals: torch.Tensor, weights: torch.Tensor, r_opp: torch.Tensor
        ) -> torch.Tensor:
            w_emb, w_blk = weights.split((self.emb_dim, COMBO_DYN_BLOCKER_DIM), dim=1)
            # Blocker weights: the whole opponent range, then its tiers from strongest to weakest.
            tier_w = w_blk[:, :1] + w_blk[:, 1:].flip(1)
            blockers = blocked_mass(r_opp * tier_w.gather(1, clusters >> 4), *pairs)
            static = torch.bmm(combo_emb, w_emb[:, :, None]).squeeze(-1)
            return cluster_vals.gather(1, clusters) + static + blockers

        cl0, cl1 = self.head(h1).split(TURN_CLUSTERS, dim=1)
        wp0, wp1 = self.head_w(h1).chunk(2, dim=1)
        return _project_zero_sum(combo_values(cl0, wp0, r1), combo_values(cl1, wp1, r0), w0, w1)


class ComboTrainNet(nn.Module):
    """Adapts a per-combo net to the trainers, whose 2nd and 3rd inputs are the loss weights."""

    def __init__(self, net: CompactTurnCFVNet) -> None:
        super().__init__()
        self.net = net

    @override
    def forward(
        self, ctx: torch.Tensor, w0: torch.Tensor, w1: torch.Tensor, *rest: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor]:
        m0, m1, clusters, combo_feats, r0, r1 = rest
        emb = self.net.encode_board_combos(combo_feats, ctx[:, :_BOARD_FEAT_DIM])
        return self.net.eval_combos(ctx, m0, m1, clusters, emb, r0, r1, w0, w1)


def combo_train_inputs(
    cluster_inputs: tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor],
    reaches: tuple[torch.Tensor, torch.Tensor],
    weights: tuple[torch.Tensor, torch.Tensor],
    combo_feats: np.ndarray,
) -> tuple[torch.Tensor, ...]:
    """Build `ComboTrainNet` inputs from (ctx, m0, m1, clusters), reaches and joint weights."""
    ctx, m0, m1, cl = cluster_inputs
    w0, w1, r0, r1 = (x / x.sum(dim=1, keepdim=True).clamp_min(1e-12) for x in (*weights, *reaches))
    return ctx, w0, w1, m0, m1, cl, torch.from_numpy(combo_feats).to(ctx.device), r0, r1


class FullTurnCFVNet(nn.Module):
    """Combo-equivariant 1,128-combo GPU Turn-End CFV net for Flop solving and ReBeL."""

    def __init__(self, hidden_dim: int = 256) -> None:
        super().__init__()
        if hidden_dim < 16:
            raise ValueError(f"hidden_dim must be >= 16, got {hidden_dim}")
        self.hidden_dim = hidden_dim
        self.pbs_in = nn.Linear(TURN_CTX_DIM + 2 * TURN_CLUSTERS, hidden_dim)
        self.pbs_b1 = nn.Linear(hidden_dim, hidden_dim)
        self.pbs_b2 = nn.Linear(hidden_dim, hidden_dim)
        self.cl_emb = nn.Embedding(TURN_CLUSTERS, 32)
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
        m0 = torch.zeros((bsz, TURN_CLUSTERS), dtype=r0.dtype, device=r0.device)
        m1 = torch.zeros_like(m0)
        m0.scatter_add_(1, clusters, r0)
        m1.scatter_add_(1, clusters, r1)
        h_pbs = F.silu(self.pbs_in(torch.cat([ctx, m0, m1], dim=1)))
        h_pbs = F.silu(self.pbs_b2(F.silu(self.pbs_b1(h_pbs))) + h_pbs)
        c_feat = torch.cat(
            [
                self.cl_emb(clusters),
                torch.log1p(r0 * TURN_COMBOS).unsqueeze(-1),
                torch.log1p(r1 * TURN_COMBOS).unsqueeze(-1),
            ],
            dim=-1,
        )
        raw = self.combo_out(F.silu(h_pbs[:, None, :] + self.combo_fc(c_feat)))
        vo1 = turn_valid_opp_mass(r1) if v_opp1 is None else v_opp1
        vo0 = turn_valid_opp_mass(r0) if v_opp0 is None else v_opp0
        return _project_zero_sum(raw[:, :, 0], raw[:, :, 1], r0 * vo1, r1 * vo0)


def _compact_tensors(model: CompactTurnCFVNet) -> tuple[torch.Tensor, ...]:
    layers = (model.head_w, model.c_enc1, model.c_enc2) if model.emb_dim > 0 else ()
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
        *(t for layer in layers for t in (layer.weight, layer.bias)),
    )


def export_cfv_bin(
    model: CompactTurnCFVNet, out_path: Path, v1_magic: bytes, v2_magic: bytes
) -> Path:
    """Export to little-endian float32 `.bin`: v1 for a cluster-only net, v2 for a per-combo net."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    header = v1_magic + struct.pack("<I", model.hidden_dim)
    if model.emb_dim > 0:
        header = v2_magic + struct.pack("<III", model.hidden_dim, model.emb_dim, model.enc_hidden)
    payload = b"".join(
        t.detach().cpu().numpy().astype("<f4").tobytes() for t in _compact_tensors(model)
    )
    out_path.write_bytes(header + payload)
    return out_path


def load_cfv_bin(path: Path, v1_magic: bytes, v2_magic: bytes) -> CompactTurnCFVNet:
    """Load a v1 or v2 `.bin` export, told apart by magic, and validate its byte size."""
    raw = path.read_bytes()
    off = {v1_magic: 12, v2_magic: 20}.get(raw[:8], 0)
    if off == 0 or len(raw) < off or (off == 20 and raw[12:16] == bytes(4)):
        raise ValueError(f"Invalid CFV binary header in {path}")
    model = CompactTurnCFVNet(*struct.unpack(f"<{(off - 8) // 4}I", raw[8:off]))
    tensors = _compact_tensors(model)
    expected = off + sum(t.numel() * 4 for t in tensors)
    if len(raw) != expected:
        raise ValueError(f"Expected {expected} bytes in {path}, got {len(raw)}")
    with torch.no_grad():
        for t in tensors:
            nbytes = t.numel() * 4
            arr = np.frombuffer(raw, dtype="<f4", count=t.numel(), offset=off).reshape(t.shape)
            t.copy_(torch.from_numpy(arr.copy()))
            off += nbytes
    return model


def export_turn_cfv_bin(model: CompactTurnCFVNet, out_path: Path) -> Path:
    """Export a Turn CFV net as `TCFV01` (cluster-only) or `TCFV02` (per-combo)."""
    return export_cfv_bin(model, out_path, TURN_CFV_MAGIC, TURN_CFV_V2_MAGIC)


def load_turn_cfv_bin(path: Path) -> CompactTurnCFVNet:
    """Load a `TCFV01` or `TCFV02` Turn CFV net."""
    return load_cfv_bin(path, TURN_CFV_MAGIC, TURN_CFV_V2_MAGIC)


@dataclass(frozen=True, slots=True)
class TurnCFVTrainResult:
    """Validation metrics and artifact paths for trained Turn-End CFV networks."""

    compact_val_mae_pot: float
    full_val_mae_pot: float
    compact_bin_path: Path
    full_ckpt_path: Path


def _weighted_huber(
    pred: torch.Tensor, target: torch.Tensor, mass: torch.Tensor, active_bonus: float
) -> torch.Tensor:
    w = mass + active_bonus * (mass > 0).to(dtype=mass.dtype)
    w = w / w.sum(dim=1, keepdim=True).clamp_min(1e-12)
    return (w * F.huber_loss(pred, target, reduction="none", delta=0.25)).sum(dim=1).mean()


def _train_model(
    model: nn.Module,
    tr_inputs: tuple[torch.Tensor, ...],
    tr_targets: tuple[torch.Tensor, torch.Tensor],
    *,
    epochs: int,
    batch_size: int,
    lr: float,
    active_bonus: float,
    seed: int,
) -> None:
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(epochs, 1))
    n = tr_inputs[0].shape[0]
    gen = torch.Generator(device=tr_inputs[0].device).manual_seed(seed)
    model.train()
    for _ in range(epochs):
        perm = torch.randperm(n, device=tr_inputs[0].device, generator=gen)
        for idx in perm.split(batch_size):
            opt.zero_grad(set_to_none=True)
            p0, p1 = model(*(t[idx] for t in tr_inputs))
            loss = _weighted_huber(p0, tr_targets[0][idx], tr_inputs[1][idx], active_bonus) + (
                _weighted_huber(p1, tr_targets[1][idx], tr_inputs[2][idx], active_bonus)
            )
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
        sched.step()
    model.eval()


def _validate_turn_dataset_values(data: np.lib.npyio.NpzFile) -> None:
    for k in ("board_feats", "spr", "r0", "r1", "cfv0", "cfv1", "m0", "m1", "v0", "v1"):
        if not bool(np.all(np.isfinite(data[k]))):
            raise ValueError(f"Dataset array {k!r} contains non-finite values")
    if bool(np.any(data["spr"] < 0)):
        raise ValueError("Dataset spr values must be non-negative")
    cl = data["clusters"]
    if int(cl.min()) < 0 or int(cl.max()) >= TURN_CLUSTERS:
        raise ValueError("Dataset cluster IDs out of bounds")
    for k in ("r0", "r1", "m0", "m1"):
        arr = data[k]
        if bool(np.any(arr < 0)) or not bool(np.all(arr.sum(axis=1) > 0)):
            raise ValueError(
                f"Dataset probability array {k!r} must be non-negative with positive sums"
            )


def _validate_turn_dataset(data: np.lib.npyio.NpzFile) -> int:
    req = ("board_feats", "spr", "clusters", "r0", "r1", "cfv0", "cfv1", "m0", "m1", "v0", "v1")
    missing = [k for k in ("boards", *req) if k not in data]
    if missing:
        raise ValueError(f"Dataset missing required keys: {missing}")
    n = int(data["spr"].shape[0])
    if n < 4 or data["spr"].ndim != 1:
        raise ValueError(
            f"Need at least 4 1D PBS samples to split train/val, got {data['spr'].shape}"
        )
    shapes = {
        "boards": (n, 4),
        "board_feats": (n, 8),
        "clusters": (n, TURN_COMBOS),
        "r0": (n, TURN_COMBOS),
        "r1": (n, TURN_COMBOS),
        "cfv0": (n, TURN_COMBOS),
        "cfv1": (n, TURN_COMBOS),
        "m0": (n, TURN_CLUSTERS),
        "m1": (n, TURN_CLUSTERS),
        "v0": (n, TURN_CLUSTERS),
        "v1": (n, TURN_CLUSTERS),
    }
    for k, exp in shapes.items():
        if data[k].shape != exp:
            raise ValueError(f"Dataset array {k!r} has shape {data[k].shape}, expected {exp}")
    _validate_turn_dataset_values(data)
    return n


def _cluster_blocker_weights(
    r0: torch.Tensor, r1: torch.Tensor, cl: torch.Tensor, v_opp1: torch.Tensor, v_opp0: torch.Tensor
) -> tuple[torch.Tensor, torch.Tensor]:
    bsz = r0.shape[0]
    cw0 = torch.zeros((bsz, TURN_CLUSTERS), dtype=r0.dtype, device=r0.device)
    cw1 = torch.zeros_like(cw0)
    cw0.scatter_add_(1, cl, r0 * v_opp1)
    cw1.scatter_add_(1, cl, r1 * v_opp0)
    return cw0, cw1


def train_turn_cfv_models(
    dataset_path: Path,
    out_dir: Path,
    *,
    epochs: int = 40,
    batch_size: int = 128,
    lr: float = 2e-3,
    compact_hidden: int = 96,
    emb_dim: int = 0,
    full_hidden: int = 256,
    val_frac: float = 0.1,
    seed: int = 42,
    device: torch.device | None = None,
) -> TurnCFVTrainResult:
    """Train both Compact (Node `.bin`) and Full (GPU `.pt`) Turn-End CFV networks."""
    if epochs < 1 or not (0.0 < val_frac < 0.5):
        raise ValueError(f"Invalid epochs={epochs} or val_frac={val_frac}")
    dev = device if device is not None else torch.device("cpu")
    data = np.load(dataset_path)
    n = _validate_turn_dataset(data)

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

    v_opp1, v_opp0 = turn_valid_opp_mass(r1), turn_valid_opp_mass(r0)
    cw0, cw1 = _cluster_blocker_weights(r0, r1, cl, v_opp1, v_opp0)
    ev0 = torch.where(v_opp1 > 1e-12, cfv0 / v_opp1.clamp_min(1e-12), torch.zeros_like(cfv0))
    ev1 = torch.where(v_opp0 > 1e-12, cfv1 / v_opp0.clamp_min(1e-12), torch.zeros_like(cfv1))

    n_val = max(1, round(n * val_frac))
    perm = np.random.default_rng(seed).permutation(n)
    va, tr = torch.as_tensor(perm[:n_val], device=dev), torch.as_tensor(perm[n_val:], device=dev)

    torch.manual_seed(seed)
    compact = CompactTurnCFVNet(hidden_dim=compact_hidden, emb_dim=emb_dim).to(dev)
    model, inputs, targets, bonus = compact, (ctx, m0, m1, cw0, cw1), (v0, v1), 0.02
    if emb_dim > 0:
        feats = np.stack([extract_turn_combo_features(b)[2] for b in data["boards"]])
        inputs = combo_train_inputs((ctx, m0, m1, cl), (r0, r1), (r0 * v_opp1, r1 * v_opp0), feats)
        model, targets, bonus = ComboTrainNet(compact), (ev0, ev1), 0.05 / TURN_COMBOS
    _train_model(
        model,
        tuple(t[tr] for t in inputs),
        (targets[0][tr], targets[1][tr]),
        epochs=epochs,
        batch_size=batch_size,
        lr=lr,
        active_bonus=bonus,
        seed=seed,
    )
    full = FullTurnCFVNet(hidden_dim=full_hidden).to(dev)
    _train_model(
        full,
        (ctx[tr], r0[tr], r1[tr], cl[tr], v_opp1[tr], v_opp0[tr]),
        (ev0[tr], ev1[tr]),
        epochs=epochs,
        batch_size=batch_size,
        lr=lr,
        active_bonus=0.05 / TURN_COMBOS,
        seed=seed + 1,
    )

    with torch.no_grad():
        cp0, cp1 = model(*(t[va] for t in inputs))
        if emb_dim == 0:
            cp0, cp1 = cp0.gather(1, cl[va]), cp1.gather(1, cl[va])
        c_cfv0, c_cfv1 = cp0 * v_opp1[va], cp1 * v_opp0[va]
        compact_mae = float(
            0.5
            * (
                (r0[va] * (c_cfv0 - cfv0[va]).abs()).sum(dim=1)
                + (r1[va] * (c_cfv1 - cfv1[va]).abs()).sum(dim=1)
            ).mean()
        )
        fp0, fp1 = full(ctx[va], r0[va], r1[va], cl[va], v_opp1[va], v_opp0[va])
        f_cfv0, f_cfv1 = fp0 * v_opp1[va], fp1 * v_opp0[va]
        full_mae = float(
            0.5
            * (
                (r0[va] * (f_cfv0 - cfv0[va]).abs()).sum(dim=1)
                + (r1[va] * (f_cfv1 - cfv1[va]).abs()).sum(dim=1)
            ).mean()
        )

    out_dir.mkdir(parents=True, exist_ok=True)
    bin_path = export_turn_cfv_bin(compact, out_dir / "turn-cfv-net.bin")
    ckpt_path = out_dir / "full-turn-cfv.pt"
    torch.save({"hidden_dim": full_hidden, "state_dict": full.cpu().state_dict()}, ckpt_path)
    return TurnCFVTrainResult(compact_mae, full_mae, bin_path, ckpt_path)
