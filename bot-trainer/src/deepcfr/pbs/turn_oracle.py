"""Exact 48-river Turn-End PBS oracle and training dataset generator."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from .river_solver import solve_river_pbs
from .river_terminals import build_river_board_index, eval_showdown_cfv
from .turn_features import (
    NUM_CARDS,
    TURN_CLUSTERS,
    TURN_COMBOS,
    TURN_LIVE_CARDS,
    TURN_TO_RIVER_IDX,
    extract_turn_board_features,
    turn_valid_opp_mass,
)

RIVER_CHANCE_DENOM = 44.0  # Unseen river cards after board4 + hero(2) + villain(2)


@dataclass(frozen=True, slots=True)
class TurnEndSolution:
    """Exact 48-river-averaged CFVs and 64-cluster targets for one Turn-End PBS."""

    cfv_p0: torch.Tensor  # [1128]
    cfv_p1: torch.Tensor  # [1128]
    board_feats: np.ndarray  # [8]
    clusters: np.ndarray  # [1128]
    m0: np.ndarray  # [64]
    m1: np.ndarray  # [64]
    v0: np.ndarray  # [64]
    v1: np.ndarray  # [64]


def aggregate_cluster_targets(
    reach: torch.Tensor, cfv: torch.Tensor, valid_opp: torch.Tensor, clusters: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    """Aggregate normalized cluster masses and blocker-weighted conditional EV targets."""
    r_np = reach.detach().cpu().numpy().astype(np.float64)
    r_n = r_np / max(float(r_np.sum()), 1e-30)
    c_np = cfv.detach().cpu().numpy().astype(np.float64)
    v_opp = valid_opp.detach().cpu().numpy().astype(np.float64)
    mass = np.bincount(clusters, weights=r_n, minlength=TURN_CLUSTERS).astype(np.float32)
    num = np.bincount(clusters, weights=r_n * c_np, minlength=TURN_CLUSTERS)
    den = np.bincount(clusters, weights=r_n * v_opp, minlength=TURN_CLUSTERS)
    ev = np.where(den > 1e-12, num / np.maximum(den, 1e-12), 0.0).astype(np.float32)
    return mass, ev


def _eval_turn_all_in_rivers(
    boards5: np.ndarray, r0_r: torch.Tensor, r1_r: torch.Tensor, dev: torch.device
) -> tuple[torch.Tensor, torch.Tensor]:
    """Evaluate exact pot-normalized showdown CFVs on all 48 rivers at spr=0."""
    index = build_river_board_index(boards5, device=dev)
    opp_reaches = torch.stack([r1_r, r0_r]).gather(2, index.sorted_to_orig.expand(2, -1, -1))
    half_pot = torch.full((2, TURN_LIVE_CARDS), 0.5, dtype=torch.float32, device=dev)
    cfv = eval_showdown_cfv(index, opp_reaches, half_pot)
    cfv0, cfv1 = cfv.gather(2, index.orig_to_sorted.expand(2, -1, -1))
    return cfv0, cfv1


def solve_turn_end_pbs(
    board4: np.ndarray,
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    *,
    iters: int = 128,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 3,
    device: torch.device | None = None,
) -> TurnEndSolution:
    """Solve all 48 river runouts of a Turn-End PBS and return exact 1/44-weighted CFVs."""
    b4 = np.asarray(board4, dtype=np.int32).reshape(-1)
    board_feats, clusters = extract_turn_board_features(b4)
    if reach_p0.shape != (TURN_COMBOS,) or reach_p1.shape != (TURN_COMBOS,):
        raise ValueError(f"Expected 1D reaches of length {TURN_COMBOS}")
    if spr < 0.0:
        raise ValueError(f"spr must be non-negative, got {spr}")

    dev = device if device is not None else reach_p0.device
    live_mask = np.ones(NUM_CARDS, dtype=bool)
    live_mask[b4] = False
    boards5 = np.empty((TURN_LIVE_CARDS, 5), dtype=np.int32)
    boards5[:, :4], boards5[:, 4] = b4, np.flatnonzero(live_mask).astype(np.int32)

    t2r = torch.as_tensor(TURN_TO_RIVER_IDX, dtype=torch.long, device=dev)
    r0, r1 = reach_p0.to(dev, dtype=torch.float32), reach_p1.to(dev, dtype=torch.float32)
    if spr == 0.0:
        r_cfv0, r_cfv1 = _eval_turn_all_in_rivers(boards5, r0[t2r], r1[t2r], dev)
    else:
        res = solve_river_pbs(
            boards5,
            torch.full((TURN_LIVE_CARDS,), float(spr), dtype=torch.float32, device=dev),
            r0[t2r],
            r1[t2r],
            iters=iters,
            bet_fractions=bet_fractions,
            raise_fractions=raise_fractions,
            max_raises=max_raises,
            device=dev,
        )
        r_cfv0, r_cfv1 = res.cfv_p0, res.cfv_p1
    cfv0 = torch.zeros(TURN_COMBOS, dtype=torch.float32, device=dev)
    cfv1 = torch.zeros(TURN_COMBOS, dtype=torch.float32, device=dev)
    flat_idx = t2r.reshape(-1)
    cfv0.scatter_add_(0, flat_idx, r_cfv0.reshape(-1))
    cfv1.scatter_add_(0, flat_idx, r_cfv1.reshape(-1))
    cfv0, cfv1 = cfv0 / RIVER_CHANCE_DENOM, cfv1 / RIVER_CHANCE_DENOM

    m0, v0 = aggregate_cluster_targets(r0, cfv0, turn_valid_opp_mass(r1), clusters)
    m1, v1 = aggregate_cluster_targets(r1, cfv1, turn_valid_opp_mass(r0), clusters)
    return TurnEndSolution(cfv0, cfv1, board_feats, clusters, m0, m1, v0, v1)


def sample_diverse_range(rng: np.random.Generator, clusters: np.ndarray) -> np.ndarray:
    """Sample diverse realistic poker ranges (broad, polarized, linear, or capped)."""
    n_combos = int(clusters.shape[0])
    mode = int(rng.integers(0, 4))
    hs = (clusters // 4) / 15.0
    if mode == 0:
        alpha = float(np.exp(rng.uniform(np.log(0.15), np.log(2.0))))
        w = rng.dirichlet(np.full(n_combos, alpha, dtype=np.float64))
    elif mode == 1:
        logit = 4.0 * np.abs(hs - 0.5) + 1.2 * ((clusters % 4) > 0) + rng.normal(0, 0.8, n_combos)
        w = np.exp(logit - logit.max())
    elif mode == 2:
        logit = float(rng.uniform(2.0, 6.0)) * hs + rng.normal(0, 0.7, n_combos)
        w = np.exp(logit - logit.max())
    else:
        logit = -5.0 * (hs - 0.55) ** 2 + rng.normal(0, 0.7, n_combos)
        w = np.exp(logit - logit.max())
    keep = rng.random(n_combos) < float(rng.uniform(0.15, 1.0))
    keep[int(rng.integers(0, n_combos))] = True
    w = w * keep
    return (w / w.sum()).astype(np.float32)


def save_pbs_dataset_npz(
    out_path: Path,
    records: list[tuple[np.ndarray, float, np.ndarray, np.ndarray, TurnEndSolution]],
) -> Path:
    """Write a list of PBS records to compressed `.npz`."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        out_path,
        boards=np.stack([r[0] for r in records]),
        spr=np.array([r[1] for r in records], dtype=np.float32),
        board_feats=np.stack([r[4].board_feats for r in records]),
        clusters=np.stack([r[4].clusters.astype(np.uint8) for r in records]),
        r0=np.stack([r[2] for r in records]),
        r1=np.stack([r[3] for r in records]),
        cfv0=np.stack([r[4].cfv_p0.detach().cpu().numpy() for r in records]),
        cfv1=np.stack([r[4].cfv_p1.detach().cpu().numpy() for r in records]),
        m0=np.stack([r[4].m0 for r in records]),
        m1=np.stack([r[4].m1 for r in records]),
        v0=np.stack([r[4].v0 for r in records]),
        v1=np.stack([r[4].v1 for r in records]),
    )
    return out_path


def generate_turn_pbs_dataset(
    out_path: Path,
    *,
    num_samples: int,
    iters: int = 96,
    min_spr: float = 0.15,
    max_spr: float = 25.0,
    all_in_frac: float = 0.1,
    seed: int = 42,
    device: torch.device | None = None,
) -> Path:
    """Generate an exact 48-river Turn-End PBS dataset saved as compressed `.npz`."""
    if num_samples < 1 or min_spr <= 0.0 or max_spr < min_spr or not (0.0 <= all_in_frac <= 1.0):
        raise ValueError(
            f"Invalid dataset args: samples={num_samples}, spr=[{min_spr}, {max_spr}], all_in_frac={all_in_frac}"
        )

    rng, dev = np.random.default_rng(seed), device if device is not None else torch.device("cpu")
    records: list[tuple[np.ndarray, float, np.ndarray, np.ndarray, TurnEndSolution]] = []
    for _ in range(num_samples):
        b4 = np.sort(rng.choice(NUM_CARDS, 4, replace=False)).astype(np.int32)
        all_in = float(rng.random()) < all_in_frac
        spr = 0.0 if all_in else float(np.exp(rng.uniform(np.log(min_spr), np.log(max_spr))))
        _, cl = extract_turn_board_features(b4)
        r0, r1 = sample_diverse_range(rng, cl), sample_diverse_range(rng, cl)
        sol = solve_turn_end_pbs(
            b4, spr, torch.from_numpy(r0), torch.from_numpy(r1), iters=iters, device=dev
        )
        records.append((b4, spr, r0, r1, sol))
    return save_pbs_dataset_npz(out_path, records)
