"""GPU-batched alternating DCFR+ solver and exact best-response exploitability for HU rivers."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch

from .river_terminals import (
    RIVER_COMBOS,
    RiverBoardIndex,
    build_river_board_index,
    eval_fold_cfv,
    eval_showdown_cfv,
)
from .river_tree import RiverTree, build_river_tree
from .street_play import (
    EndValues,
    Tables,
    average_strategies,
    end_stakes,
    eval_strategy,
    learn_street,
    start_learning,
)


@dataclass(frozen=True, slots=True)
class RiverSolveResult:
    """Exact DCFR+ solution for a batch of river Public Belief States."""

    cfv_p0: torch.Tensor  # [B, 1081] canonical combo order
    cfv_p1: torch.Tensor  # [B, 1081] canonical combo order
    root_strategy: torch.Tensor  # [B, A_root, 1081] canonical combo order
    avg_strategies: dict[int, torch.Tensor]  # node_id -> [B, A, 1081] sorted order
    valid_mass: torch.Tensor  # [B]
    tree: RiverTree
    index: RiverBoardIndex


def river_ends(tree: RiverTree, index: RiverBoardIndex) -> EndValues:
    """Exact fold and showdown values for reaches in the index's sorted order.

    The tree's batch may repeat the index's boards, once for each line leading to them.
    """

    def by_board(x: torch.Tensor) -> torch.Tensor:
        return x.reshape(-1, index.batch_size, *x.shape[2:])

    def values(r0: list[torch.Tensor], r1: list[torch.Tensor], player: int) -> Tables:
        opp_reaches = r1 if player == 0 else r0
        fold_opp = torch.stack([opp_reaches[nid] for nid in tree.fold_ids], dim=0)
        fold_st = torch.stack(
            [
                (1.0 if tree.nodes[nid].actor == player else -1.0) * end_stakes(tree.nodes[nid])
                for nid in tree.fold_ids
            ],
            dim=0,
        )
        sd_opp = torch.stack([opp_reaches[nid] for nid in tree.showdown_ids], dim=0)
        sd_st = torch.stack([end_stakes(tree.nodes[nid]) for nid in tree.showdown_ids], dim=0)
        folds = eval_fold_cfv(index, by_board(fold_opp), by_board(fold_st)).view_as(fold_opp)
        showdowns = eval_showdown_cfv(index, by_board(sd_opp), by_board(sd_st)).view_as(sd_opp)
        return dict(zip((*tree.fold_ids, *tree.showdown_ids), (*folds, *showdowns), strict=True))

    return values


def solve_river_pbs(
    boards: np.ndarray | torch.Tensor,
    spr: torch.Tensor,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    *,
    iters: int = 128,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 3,
    device: torch.device | None = None,
    board_index: RiverBoardIndex | None = None,
) -> RiverSolveResult:
    """Solve a batch of HU river PBSs with alternating DCFR+ and return exact CFVs."""
    if iters < 1:
        raise ValueError(f"iters must be >= 1, got {iters}")
    dev = device if device is not None else spr.device
    index = board_index if board_index is not None else build_river_board_index(boards, device=dev)
    bsz = index.batch_size
    if reach_p0.shape != (bsz, RIVER_COMBOS) or reach_p1.shape != (bsz, RIVER_COMBOS):
        raise ValueError(f"Expected reach tensors of shape ({bsz}, {RIVER_COMBOS})")

    tree = build_river_tree(
        spr.to(dev),
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=max_raises,
    )
    r0_raw = reach_p0.to(dev, dtype=torch.float32).gather(1, index.sorted_to_orig)
    r1_raw = reach_p1.to(dev, dtype=torch.float32).gather(1, index.sorted_to_orig)
    s0 = r0_raw.sum(dim=1, keepdim=True).clamp_min(1e-30)
    s1 = r1_raw.sum(dim=1, keepdim=True).clamp_min(1e-30)
    r0_s, r1_s = r0_raw / s0, r1_raw / s1
    roots = (r0_s, r1_s)

    ends = river_ends(tree, index)
    learned = start_learning(tree, RIVER_COMBOS)
    for t in range(1, iters + 1):
        for player in (0, 1):
            learn_street(tree, ends, learned, roots, player, t)

    avg_strats = average_strategies(tree, learned)
    cfv0_s = eval_strategy(tree, ends, avg_strats, roots, 0) * s1
    cfv1_s = eval_strategy(tree, ends, avg_strats, roots, 1) * s0
    valid_mass = (r0_raw * eval_fold_cfv(index, r1_raw, torch.ones(bsz, device=dev))).sum(dim=1)
    inv = index.orig_to_sorted
    root_orig = avg_strats[0].gather(2, inv[:, None, :].expand_as(avg_strats[0]))
    return RiverSolveResult(
        cfv0_s.gather(1, inv),
        cfv1_s.gather(1, inv),
        root_orig,
        avg_strats,
        valid_mass,
        tree,
        index,
    )


def river_exploitability(
    result: RiverSolveResult, reach_p0: torch.Tensor, reach_p1: torch.Tensor
) -> torch.Tensor:
    """Compute exact Nash exploitability (in pot fractions) for each river PBS in the batch."""
    dev, idx = result.index.device, result.index.sorted_to_orig
    r0_raw = reach_p0.to(dev, dtype=torch.float32).gather(1, idx)
    r1_raw = reach_p1.to(dev, dtype=torch.float32).gather(1, idx)
    r0_s = r0_raw / r0_raw.sum(dim=1, keepdim=True).clamp_min(1e-30)
    r1_s = r1_raw / r1_raw.sum(dim=1, keepdim=True).clamp_min(1e-30)
    ends = river_ends(result.tree, result.index)
    play = (result.tree, ends, result.avg_strategies, (r0_s, r1_s))
    br0, br1 = (
        (r * eval_strategy(*play, player, best_response=True)).sum(dim=1)
        for player, r in enumerate((r0_s, r1_s))
    )
    ones = torch.ones(result.index.batch_size, device=dev)
    norm_mass = (r0_s * eval_fold_cfv(result.index, r1_s, ones)).sum(dim=1).clamp_min(1e-30)
    return 0.5 * (br0 + br1) / norm_mass
