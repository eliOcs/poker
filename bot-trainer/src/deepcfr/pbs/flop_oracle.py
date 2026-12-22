"""49-turn Flop-End PBS oracle (backed by Turn solver + Turn CFV net) and dataset generator."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import torch

from .flop_features import (
    FLOP_COMBOS,
    FLOP_LIVE_CARDS,
    FLOP_TO_TURN_IDX,
    extract_flop_board_features,
    flop_valid_opp_mass,
)
from .turn_cfv_net import CompactTurnCFVNet, load_turn_cfv_bin
from .turn_features import (
    NUM_CARDS,
    TURN_CLUSTERS,
    encode_spr_features,
    extract_turn_board_features,
    turn_valid_opp_mass,
)
from .turn_oracle import (
    TurnEndSolution,
    aggregate_cluster_targets,
    sample_diverse_range,
    save_pbs_dataset_npz,
)
from .turn_solver import solve_turn_pbs

TURN_CHANCE_DENOM = 45.0  # Unseen turn cards after board3 + hero(2) + villain(2)
FlopEndSolution = TurnEndSolution


def _eval_flop_all_in_turns(
    boards4: np.ndarray,
    r0_t: torch.Tensor,
    r1_t: torch.Tensor,
    turn_leaf_net: CompactTurnCFVNet,
    dev: torch.device,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Evaluate all 49 turn boards at spr=0 (all-in checkdown) via CompactTurnCFVNet."""
    feats = [extract_turn_board_features(boards4[b]) for b in range(FLOP_LIVE_CARDS)]
    bf = np.stack([f[0] for f in feats], axis=0)
    cl = torch.from_numpy(np.stack([f[1] for f in feats], axis=0)).to(dev, dtype=torch.long)
    spr0 = np.broadcast_to(encode_spr_features(0.0), (FLOP_LIVE_CARDS, 4))
    ctx = torch.from_numpy(np.concatenate([bf, spr0], axis=1)).to(dev, dtype=torch.float32)
    vo1, vo0 = turn_valid_opp_mass(r1_t), turn_valid_opp_mass(r0_t)
    s0, s1 = r0_t.sum(dim=1, keepdim=True), r1_t.sum(dim=1, keepdim=True)
    uni = torch.full_like(r0_t, 1.0 / r0_t.shape[1])
    m0 = torch.zeros((FLOP_LIVE_CARDS, TURN_CLUSTERS), dtype=torch.float32, device=dev)
    m1, cw0, cw1 = torch.zeros_like(m0), torch.zeros_like(m0), torch.zeros_like(m0)
    m0.scatter_add_(1, cl, torch.where(s0 > 1e-30, r0_t / s0.clamp_min(1e-30), uni))
    m1.scatter_add_(1, cl, torch.where(s1 > 1e-30, r1_t / s1.clamp_min(1e-30), uni))
    cw0.scatter_add_(1, cl, r0_t * vo1)
    cw1.scatter_add_(1, cl, r1_t * vo0)
    use_cw = cw0.sum(dim=1, keepdim=True) > 1e-12 * s0 * s1
    with torch.no_grad():
        v0, v1 = turn_leaf_net.to(dev).eval()(
            ctx, m0, m1, torch.where(use_cw, cw0, m0), torch.where(use_cw, cw1, m1)
        )
    return v0.gather(1, cl) * vo1, v1.gather(1, cl) * vo0


def solve_flop_end_pbs(
    board3: np.ndarray,
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    turn_leaf_net: CompactTurnCFVNet,
    *,
    iters: int = 64,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 2,
    device: torch.device | None = None,
) -> FlopEndSolution:
    """Solve all 49 turn runouts of a Flop-End PBS and return exact 1/45-weighted CFVs."""
    b3 = np.asarray(board3, dtype=np.int32).reshape(-1)
    board_feats, clusters = extract_flop_board_features(b3)
    if reach_p0.shape != (FLOP_COMBOS,) or reach_p1.shape != (FLOP_COMBOS,):
        raise ValueError(f"Expected 1D reaches of length {FLOP_COMBOS}")
    if spr < 0.0:
        raise ValueError(f"spr must be non-negative, got {spr}")

    dev = device if device is not None else reach_p0.device
    live_mask = np.ones(NUM_CARDS, dtype=bool)
    live_mask[b3] = False
    boards4 = np.empty((FLOP_LIVE_CARDS, 4), dtype=np.int32)
    boards4[:, :3], boards4[:, 3] = b3, np.flatnonzero(live_mask).astype(np.int32)

    f2t = torch.as_tensor(FLOP_TO_TURN_IDX, dtype=torch.long, device=dev)
    r0, r1 = reach_p0.to(dev, dtype=torch.float32), reach_p1.to(dev, dtype=torch.float32)
    if spr == 0.0:
        t_cfv0, t_cfv1 = _eval_flop_all_in_turns(boards4, r0[f2t], r1[f2t], turn_leaf_net, dev)
    else:
        res = solve_turn_pbs(
            boards4,
            torch.full((FLOP_LIVE_CARDS,), float(spr), dtype=torch.float32, device=dev),
            r0[f2t],
            r1[f2t],
            turn_leaf_net,
            iters=iters,
            bet_fractions=bet_fractions,
            raise_fractions=raise_fractions,
            max_raises=max_raises,
            device=dev,
        )
        t_cfv0, t_cfv1 = res.cfv_p0, res.cfv_p1

    cfv0 = torch.zeros(FLOP_COMBOS, dtype=torch.float32, device=dev)
    cfv1 = torch.zeros(FLOP_COMBOS, dtype=torch.float32, device=dev)
    flat_idx = f2t.reshape(-1)
    cfv0.scatter_add_(0, flat_idx, t_cfv0.reshape(-1))
    cfv1.scatter_add_(0, flat_idx, t_cfv1.reshape(-1))
    cfv0, cfv1 = cfv0 / TURN_CHANCE_DENOM, cfv1 / TURN_CHANCE_DENOM

    m0, v0 = aggregate_cluster_targets(r0, cfv0, flop_valid_opp_mass(r1), clusters)
    m1, v1 = aggregate_cluster_targets(r1, cfv1, flop_valid_opp_mass(r0), clusters)
    return FlopEndSolution(cfv0, cfv1, board_feats, clusters, m0, m1, v0, v1)


def generate_flop_pbs_dataset(
    out_path: Path,
    turn_net_path: Path,
    *,
    num_samples: int,
    iters: int = 64,
    min_spr: float = 0.15,
    max_spr: float = 25.0,
    all_in_frac: float = 0.1,
    seed: int = 42,
    device: torch.device | None = None,
) -> Path:
    """Generate a 49-turn Flop-End PBS dataset saved as compressed `.npz`."""
    if num_samples < 1 or min_spr <= 0.0 or max_spr < min_spr or not (0.0 <= all_in_frac <= 0.5):
        raise ValueError(
            f"Invalid dataset args: samples={num_samples}, spr=[{min_spr}, {max_spr}], all_in_frac={all_in_frac}"
        )

    dev = device if device is not None else torch.device("cpu")
    turn_net = load_turn_cfv_bin(turn_net_path).to(dev).eval()
    rng = np.random.default_rng(seed)
    records: list[tuple[np.ndarray, float, np.ndarray, np.ndarray, FlopEndSolution]] = []
    for _ in range(num_samples):
        b3 = np.sort(rng.choice(NUM_CARDS, 3, replace=False)).astype(np.int32)
        spr = (
            0.0
            if float(rng.random()) < all_in_frac
            else float(np.exp(rng.uniform(np.log(min_spr), np.log(max_spr))))
        )
        _, cl = extract_flop_board_features(b3)
        r0, r1 = sample_diverse_range(rng, cl), sample_diverse_range(rng, cl)
        sol = solve_flop_end_pbs(
            b3, spr, torch.from_numpy(r0), torch.from_numpy(r1), turn_net, iters=iters, device=dev
        )
        records.append((b3, spr, r0, r1, sol))

    return save_pbs_dataset_npz(out_path, records)
