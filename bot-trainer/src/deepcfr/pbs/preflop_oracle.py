"""169-class Preflop-End PBS oracle (backed by GPU Flop solver + Flop CFV net)."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from deepcfr.games.preflop_equity import PREFLOP_EQUITY_HU

from .flop_cfv_net import load_flop_cfv_bin
from .flop_features import (
    FLOP_CLUSTERS,
    FLOP_COMBOS,
    FLOP_LIVE_CARDS,
    extract_flop_board_features,
    flop_valid_opp_mass,
)
from .flop_solver import solve_flop_pbs
from .turn_cfv_net import CompactTurnCFVNet
from .turn_features import NUM_CARDS, encode_spr_features

PREFLOP_LIVE_CARDS = NUM_CARDS
PREFLOP_COMBOS = PREFLOP_LIVE_CARDS * (PREFLOP_LIVE_CARDS - 1) // 2  # 1326
PREFLOP_CLASSES = 169
PREFLOP_CTX_DIM = 4

_PF_I, _PF_J = np.triu_indices(PREFLOP_LIVE_CARDS, k=1)
_FLOP_I, _FLOP_J = np.triu_indices(FLOP_LIVE_CARDS, k=1)
_PF_PAIR_LUT = np.full((PREFLOP_LIVE_CARDS, PREFLOP_LIVE_CARDS), -1, dtype=np.int64)
_PF_PAIR_LUT[_PF_I, _PF_J] = np.arange(PREFLOP_COMBOS, dtype=np.int64)
_PF_PAIR_LUT[_PF_J, _PF_I] = np.arange(PREFLOP_COMBOS, dtype=np.int64)
_PF_CARD_COMBOS = np.stack(
    [np.flatnonzero((k == _PF_I) | (k == _PF_J)) for k in range(PREFLOP_LIVE_CARDS)], axis=0
).astype(np.int64)  # [52, 51]

_PF_R0, _PF_R1 = _PF_I >> 2, _PF_J >> 2
_PF_HI, _PF_LO = np.maximum(_PF_R0, _PF_R1), np.minimum(_PF_R0, _PF_R1)
PREFLOP_COMBO_CLASS = np.where(
    (_PF_I & 3) == (_PF_J & 3), _PF_HI * 13 + _PF_LO, _PF_LO * 13 + _PF_HI
).astype(np.int64)
PREFLOP_CLASS_COUNTS = np.bincount(PREFLOP_COMBO_CLASS, minlength=PREFLOP_CLASSES).astype(
    np.float32
)
_HU_EQ_169 = np.asarray(PREFLOP_EQUITY_HU, dtype=np.float32)
_HU_ORDER_DESC = np.argsort(-_HU_EQ_169)
_SUITED_MASK = np.array([(i // 13) > (i % 13) for i in range(PREFLOP_CLASSES)], dtype=bool)


@dataclass(frozen=True, slots=True)
class PreflopEndSolution:
    """Flop-entry (Preflop-End) 169-class PBS solution with p0=BB (OOP) and p1=SB (IP)."""

    m0: torch.Tensor  # [169] OOP class mass
    m1: torch.Tensor  # [169] IP class mass
    w0: torch.Tensor  # [169] OOP blocker-weighted class mass
    w1: torch.Tensor  # [169] IP blocker-weighted class mass
    v0: torch.Tensor  # [169] OOP class EVs in flop-pot units (zero-sum)
    v1: torch.Tensor  # [169] IP class EVs in flop-pot units (zero-sum)


def encode_preflop_spr_features(spr: float | np.ndarray) -> np.ndarray:
    """Encode preflop/flop-entry SPR (0..100+) into 4 bounded scale-aware float32 features."""
    s = np.asarray(spr, dtype=np.float32)
    return np.stack(
        [np.log1p(s) / 4.6, s / (1.0 + s), 1.0 / (1.0 + s), np.minimum(s, 100.0) / 100.0],
        axis=-1,
    ).astype(np.float32)


def preflop_valid_opp_mass(reach_opp: torch.Tensor) -> torch.Tensor:
    """Exact card-removal non-colliding opponent reach mass for all 1,326 preflop combos."""
    is_1d = reach_opp.ndim == 1
    opp = reach_opp[None] if is_1d else reach_opp
    dev = opp.device
    cc = torch.as_tensor(_PF_CARD_COMBOS, dtype=torch.long, device=dev)
    pi = torch.as_tensor(_PF_I, dtype=torch.long, device=dev)
    pj = torch.as_tensor(_PF_J, dtype=torch.long, device=dev)
    card_sum = opp[:, cc].sum(dim=2)
    valid = opp.sum(dim=1, keepdim=True) - card_sum[:, pi] - card_sum[:, pj] + opp
    return valid[0] if is_1d else valid


def expand_class_range(m169: np.ndarray) -> np.ndarray:
    """Expand a 169-class probability distribution into a suit-symmetric 1,326-combo range."""
    arr = np.asarray(m169, dtype=np.float32).reshape(-1)
    if arr.shape != (PREFLOP_CLASSES,) or bool(np.any(arr < 0)) or float(arr.sum()) <= 0.0:
        raise ValueError("m169 must be a non-negative 169-element vector with positive sum")
    probs = arr / float(arr.sum())
    return (probs[PREFLOP_COMBO_CLASS] / PREFLOP_CLASS_COUNTS[PREFLOP_COMBO_CLASS]).astype(
        np.float32
    )


def pf_to_flop_indices(boards3: np.ndarray) -> np.ndarray:
    """Map each flop board's 1,176 canonical combos into 0..1325 preflop combo indices."""
    arr = np.asarray(boards3, dtype=np.int32)
    out = np.empty((arr.shape[0], FLOP_COMBOS), dtype=np.int64)
    for k in range(arr.shape[0]):
        mask = np.ones(PREFLOP_LIVE_CARDS, dtype=bool)
        mask[arr[k]] = False
        live = np.flatnonzero(mask)
        out[k] = _PF_PAIR_LUT[live[_FLOP_I], live[_FLOP_J]]
    return out


def _eval_preflop_all_in_flops(
    boards3: np.ndarray,
    r0_f: torch.Tensor,
    r1_f: torch.Tensor,
    flop_leaf_net: CompactTurnCFVNet,
    dev: torch.device,
) -> tuple[torch.Tensor, torch.Tensor]:
    k_flops = boards3.shape[0]
    feats = [extract_flop_board_features(boards3[k]) for k in range(k_flops)]
    bf = np.stack([f[0] for f in feats], axis=0)
    cl = torch.from_numpy(np.stack([f[1] for f in feats], axis=0)).to(dev, dtype=torch.long)
    ctx = torch.from_numpy(
        np.concatenate([bf, np.broadcast_to(encode_spr_features(0.0), (k_flops, 4))], axis=1)
    ).to(dev, dtype=torch.float32)
    vo1, vo0 = flop_valid_opp_mass(r1_f), flop_valid_opp_mass(r0_f)
    s0, s1 = r0_f.sum(dim=1, keepdim=True), r1_f.sum(dim=1, keepdim=True)
    uni = torch.full_like(r0_f, 1.0 / FLOP_COMBOS)
    m0 = torch.zeros((k_flops, FLOP_CLUSTERS), dtype=torch.float32, device=dev)
    m1, cw0, cw1 = torch.zeros_like(m0), torch.zeros_like(m0), torch.zeros_like(m0)
    m0.scatter_add_(1, cl, torch.where(s0 > 1e-30, r0_f / s0.clamp_min(1e-30), uni))
    m1.scatter_add_(1, cl, torch.where(s1 > 1e-30, r1_f / s1.clamp_min(1e-30), uni))
    cw0.scatter_add_(1, cl, r0_f * vo1)
    cw1.scatter_add_(1, cl, r1_f * vo0)
    use_cw = cw0.sum(dim=1, keepdim=True) > 1e-12 * s0 * s1
    with torch.no_grad():
        v0, v1 = flop_leaf_net.to(dev).eval()(
            ctx, m0, m1, torch.where(use_cw, cw0, m0), torch.where(use_cw, cw1, m1)
        )
    return v0.gather(1, cl) * vo1, v1.gather(1, cl) * vo0


def _ratio_class_ev(
    cl_flat: torch.Tensor, r_flat: torch.Tensor, cfv_flat: torch.Tensor, vo_flat: torch.Tensor
) -> torch.Tensor:
    z = torch.zeros(PREFLOP_CLASSES, dtype=torch.float32, device=r_flat.device)
    w_num, w_den, u_num, u_den = z.clone(), z.clone(), z.clone(), z.clone()
    w_num.scatter_add_(0, cl_flat, r_flat * cfv_flat)
    w_den.scatter_add_(0, cl_flat, r_flat * vo_flat)
    u_num.scatter_add_(0, cl_flat, cfv_flat)
    u_den.scatter_add_(0, cl_flat, vo_flat)
    u_ev = torch.where(u_den > 1e-12, u_num / u_den.clamp_min(1e-12), z)
    return torch.where(w_den > 1e-12, w_num / w_den.clamp_min(1e-12), u_ev)


def solve_preflop_end_pbs(
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    flop_leaf_net: CompactTurnCFVNet,
    *,
    num_flops: int = 64,
    iters: int = 64,
    bet_fractions: tuple[float, ...] = (0.33, 0.75),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 2,
    seed: int = 42,
    device: torch.device | None = None,
) -> PreflopEndSolution:
    """Solve K random flops of a Preflop-End PBS (p0=BB OOP, p1=SB IP) via ratio estimator."""
    if reach_p0.shape != (PREFLOP_COMBOS,) or reach_p1.shape != (PREFLOP_COMBOS,):
        raise ValueError(f"Expected 1D reaches of length {PREFLOP_COMBOS}")
    if spr < 0.0 or num_flops < 1:
        raise ValueError(f"spr must be >= 0 and num_flops >= 1, got spr={spr}, k={num_flops}")

    dev = device if device is not None else reach_p0.device
    r0 = reach_p0.to(dev, dtype=torch.float32)
    r1 = reach_p1.to(dev, dtype=torch.float32)
    r0, r1 = r0 / r0.sum().clamp_min(1e-30), r1 / r1.sum().clamp_min(1e-30)

    rng = np.random.default_rng(seed)
    boards3 = np.stack(
        [np.sort(rng.choice(NUM_CARDS, 3, replace=False)) for _ in range(num_flops)], axis=0
    ).astype(np.int32)
    pf2f = torch.as_tensor(pf_to_flop_indices(boards3), dtype=torch.long, device=dev)
    r0_f, r1_f = r0[pf2f], r1[pf2f]

    if spr == 0.0:
        f_cfv0, f_cfv1 = _eval_preflop_all_in_flops(boards3, r0_f, r1_f, flop_leaf_net, dev)
    else:
        res = solve_flop_pbs(
            boards3,
            torch.full((num_flops,), float(spr), dtype=torch.float32, device=dev),
            r0_f,
            r1_f,
            flop_leaf_net,
            iters=iters,
            bet_fractions=bet_fractions,
            raise_fractions=raise_fractions,
            max_raises=max_raises,
            device=dev,
        )
        f_cfv0, f_cfv1 = res.cfv_p0, res.cfv_p1

    pf_cls = torch.as_tensor(PREFLOP_COMBO_CLASS, dtype=torch.long, device=dev)
    cl_flat = pf_cls[pf2f].reshape(-1)
    vo1_f, vo0_f = flop_valid_opp_mass(r1_f), flop_valid_opp_mass(r0_f)
    v0 = _ratio_class_ev(cl_flat, r0_f.reshape(-1), f_cfv0.reshape(-1), vo1_f.reshape(-1))
    v1 = _ratio_class_ev(cl_flat, r1_f.reshape(-1), f_cfv1.reshape(-1), vo0_f.reshape(-1))

    z = torch.zeros(PREFLOP_CLASSES, dtype=torch.float32, device=dev)
    m0, m1, cw0, cw1 = z.clone(), z.clone(), z.clone(), z.clone()
    m0.scatter_add_(0, pf_cls, r0)
    m1.scatter_add_(0, pf_cls, r1)
    cw0.scatter_add_(0, pf_cls, r0 * preflop_valid_opp_mass(r1))
    cw1.scatter_add_(0, pf_cls, r1 * preflop_valid_opp_mass(r0))
    use_cw = float(cw0.sum().item()) > 1e-12
    w0 = cw0 / cw0.sum().clamp_min(1e-12) if use_cw else m0
    w1 = cw1 / cw1.sum().clamp_min(1e-12) if use_cw else m1
    shift = 0.5 * ((w0 * v0).sum() + (w1 * v1).sum())
    return PreflopEndSolution(m0, m1, w0, w1, v0 - shift, v1 - shift)


def sample_preflop_range(rng: np.random.Generator) -> np.ndarray:
    """Sample a diverse realistic HU preflop range (linear, capped, polarized, or Dirichlet)."""
    u = float(rng.random())
    w = np.zeros(PREFLOP_CLASSES, dtype=np.float32)
    if u < 0.30:
        cut = int(rng.integers(5, 155))
        w[_HU_ORDER_DESC[:cut]] = rng.uniform(0.3, 1.0, size=cut).astype(np.float32)
    elif u < 0.55:
        lo = int(rng.integers(5, 35))
        hi = int(rng.integers(lo + 15, min(lo + 120, PREFLOP_CLASSES)))
        w[_HU_ORDER_DESC[lo:hi]] = rng.uniform(0.3, 1.0, size=hi - lo).astype(np.float32)
    elif u < 0.80:
        top = int(rng.integers(3, 24))
        w[_HU_ORDER_DESC[:top]] = rng.uniform(0.5, 1.0, size=top).astype(np.float32)
        bluff_lo = int(rng.integers(top + 25, 110))
        bluff_hi = min(bluff_lo + int(rng.integers(10, 40)), PREFLOP_CLASSES)
        bluff_idx = _HU_ORDER_DESC[bluff_lo:bluff_hi]
        suit_boost = np.where(_SUITED_MASK[bluff_idx], 2.5, 0.4).astype(np.float32)
        w[bluff_idx] = rng.uniform(0.1, 0.8, size=len(bluff_idx)).astype(np.float32) * suit_boost
    else:
        alpha = float(np.exp(rng.uniform(np.log(0.1), np.log(2.0))))
        w = rng.dirichlet(alpha * PREFLOP_CLASS_COUNTS).astype(np.float32)
        return expand_class_range(w)
    m169 = w * PREFLOP_CLASS_COUNTS + float(rng.uniform(0.0, 0.02)) * PREFLOP_CLASS_COUNTS
    return expand_class_range(m169)


def generate_preflop_pbs_dataset(
    out_path: Path,
    flop_net_path: Path,
    *,
    num_samples: int,
    num_flops: int = 64,
    iters: int = 64,
    min_spr: float = 0.15,
    max_spr: float = 100.0,
    all_in_frac: float = 0.1,
    seed: int = 42,
    device: torch.device | None = None,
) -> Path:
    """Generate a Preflop-End 169-class PBS training dataset saved as compressed `.npz`."""
    if (
        num_samples < 1
        or num_flops < 1
        or min_spr <= 0.0
        or max_spr < min_spr
        or not (0.0 <= all_in_frac <= 0.5)
    ):
        raise ValueError(f"Invalid dataset args: samples={num_samples}, flops={num_flops}")

    dev = device if device is not None else torch.device("cpu")
    flop_net = load_flop_cfv_bin(flop_net_path).to(dev).eval()
    rng = np.random.default_rng(seed)
    sprs = np.empty(num_samples, dtype=np.float32)
    bufs = [np.empty((num_samples, PREFLOP_CLASSES), dtype=np.float32) for _ in range(6)]
    m0s, m1s, w0s, w1s, v0s, v1s = bufs

    for i in range(num_samples):
        spr = (
            0.0
            if float(rng.random()) < all_in_frac
            else float(np.exp(rng.uniform(np.log(min_spr), np.log(max_spr))))
        )
        sol = solve_preflop_end_pbs(
            spr,
            torch.from_numpy(sample_preflop_range(rng)),
            torch.from_numpy(sample_preflop_range(rng)),
            flop_net,
            num_flops=num_flops,
            iters=iters,
            seed=int(rng.integers(0, 2**31 - 1)),
            device=dev,
        )
        sprs[i] = spr
        for arr, t in zip(bufs, (sol.m0, sol.m1, sol.w0, sol.w1, sol.v0, sol.v1), strict=True):
            arr[i] = t.cpu().numpy()

    out_path.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(out_path, spr=sprs, m0=m0s, m1=m1s, w0=w0s, w1=w1s, v0=v0s, v1=v1s)
    return out_path
