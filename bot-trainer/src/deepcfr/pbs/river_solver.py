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
from .river_tree import RiverNode, RiverTree, build_river_tree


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


def _node_legal(node: RiverNode) -> torch.Tensor:
    assert node.legal is not None
    return node.legal


def _node_stakes(node: RiverNode) -> torch.Tensor:
    assert node.stakes is not None
    return node.stakes


def _eval_all_terminals(
    tree: RiverTree, index: RiverBoardIndex, opp_reaches: list[torch.Tensor], player: int
) -> dict[int, torch.Tensor]:
    vals: dict[int, torch.Tensor] = {}
    fold_opp = torch.stack([opp_reaches[nid] for nid in tree.fold_ids], dim=0)
    fold_st = torch.stack(
        [
            (1.0 if tree.nodes[nid].actor == player else -1.0) * _node_stakes(tree.nodes[nid])
            for nid in tree.fold_ids
        ],
        dim=0,
    )
    fold_vals = eval_fold_cfv(index, fold_opp, fold_st)
    for i, nid in enumerate(tree.fold_ids):
        vals[nid] = fold_vals[i]

    sd_opp = torch.stack([opp_reaches[nid] for nid in tree.showdown_ids], dim=0)
    sd_st = torch.stack([_node_stakes(tree.nodes[nid]) for nid in tree.showdown_ids], dim=0)
    sd_vals = eval_showdown_cfv(index, sd_opp, sd_st)
    for i, nid in enumerate(tree.showdown_ids):
        vals[nid] = sd_vals[i]
    return vals


def regret_match(regrets: torch.Tensor, legal: torch.Tensor) -> torch.Tensor:
    """Convert batched regrets [B, A, C] and legal mask [B, A] into a valid strategy."""
    pos = regrets.clamp_min(0.0) * legal[:, :, None]
    denom = pos.sum(dim=1, keepdim=True)
    legal_f = legal[:, :, None].to(dtype=regrets.dtype)
    uniform = legal_f / legal_f.sum(dim=1, keepdim=True)
    return torch.where(denom > 1e-12, pos / denom.clamp_min(1e-12), uniform)


def propagate_reaches(
    tree: RiverTree, strategies: dict[int, torch.Tensor], root_reach: torch.Tensor, player: int
) -> list[torch.Tensor]:
    """Propagate one player's reach tensor [B, C] down all nodes of a single-street tree."""
    reaches: list[torch.Tensor] = [root_reach] * len(tree.nodes)
    for nid in tree.decision_ids:
        node = tree.nodes[nid]
        parent_r = reaches[nid]
        if node.actor == player:
            strat = strategies[nid]
            for a, cid in enumerate(node.children):
                reaches[cid] = parent_r * strat[:, a, :]
        else:
            for cid in node.children:
                reaches[cid] = parent_r
    return reaches


def eval_river_strategy(
    tree: RiverTree,
    index: RiverBoardIndex,
    strategies: dict[int, torch.Tensor],
    opp_root_reach: torch.Tensor,
    player: int,
    *,
    best_response: bool = False,
) -> torch.Tensor:
    opp_reaches = propagate_reaches(tree, strategies, opp_root_reach, 1 - player)
    vals = _eval_all_terminals(tree, index, opp_reaches, player)
    for nid in reversed(tree.decision_ids):
        node = tree.nodes[nid]
        child_stack = torch.stack([vals[cid] for cid in node.children], dim=1)
        if node.actor != player:
            vals[nid] = child_stack.sum(dim=1)
        elif best_response:
            vals[nid] = (
                child_stack.masked_fill(~_node_legal(node)[:, :, None], float("-inf"))
                .max(dim=1)
                .values
            )
        else:
            vals[nid] = (strategies[nid] * child_stack).sum(dim=1)
    return vals[0]


def dcfr_river_update(
    tree: RiverTree,
    index: RiverBoardIndex,
    regrets: dict[int, torch.Tensor],
    strat_sums: dict[int, torch.Tensor],
    cur_strats: dict[int, torch.Tensor],
    roots: tuple[torch.Tensor, torch.Tensor],
    player: int,
    iter_idx: int,
) -> torch.Tensor:
    """Update one player's regrets and strategies; return their root CFVs before the update."""
    my_reaches = propagate_reaches(tree, cur_strats, roots[player], player)
    opp_reaches = propagate_reaches(tree, cur_strats, roots[1 - player], 1 - player)
    vals = _eval_all_terminals(tree, index, opp_reaches, player)
    pos_disc = (iter_idx**1.5) / (iter_idx**1.5 + 1.0)
    strat_w = float(iter_idx * iter_idx)
    for nid in reversed(tree.decision_ids):
        node = tree.nodes[nid]
        child_stack = torch.stack([vals[cid] for cid in node.children], dim=1)
        if node.actor != player:
            vals[nid] = child_stack.sum(dim=1)
            continue
        strat = cur_strats[nid]
        node_val = (strat * child_stack).sum(dim=1)
        vals[nid] = node_val
        legal = _node_legal(node)
        inst_regret = (child_stack - node_val[:, None, :]) * legal[:, :, None]
        regrets[nid] = (regrets[nid] * pos_disc + inst_regret).clamp_min(0.0)
        strat_sums[nid] = strat_sums[nid] + (strat_w * my_reaches[nid][:, None, :] * strat)
        cur_strats[nid] = regret_match(regrets[nid], legal)
    return vals[0]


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

    regrets = {
        nid: torch.zeros((bsz, len(tree.nodes[nid].children), RIVER_COMBOS), device=dev)
        for nid in tree.decision_ids
    }
    strat_sums = {nid: torch.zeros_like(t) for nid, t in regrets.items()}
    cur_strats = {
        nid: regret_match(regrets[nid], _node_legal(tree.nodes[nid])) for nid in tree.decision_ids
    }
    for t in range(1, iters + 1):
        dcfr_river_update(tree, index, regrets, strat_sums, cur_strats, roots, 0, t)
        dcfr_river_update(tree, index, regrets, strat_sums, cur_strats, roots, 1, t)

    avg_strats = {
        nid: regret_match(strat_sums[nid], _node_legal(tree.nodes[nid]))
        for nid in tree.decision_ids
    }
    cfv0_s = eval_river_strategy(tree, index, avg_strats, r1_s, 0) * s1
    cfv1_s = eval_river_strategy(tree, index, avg_strats, r0_s, 1) * s0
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
    br0 = (
        r0_s
        * eval_river_strategy(
            result.tree, result.index, result.avg_strategies, r1_s, 0, best_response=True
        )
    ).sum(dim=1)
    br1 = (
        r1_s
        * eval_river_strategy(
            result.tree, result.index, result.avg_strategies, r0_s, 1, best_response=True
        )
    ).sum(dim=1)
    ones = torch.ones(result.index.batch_size, device=dev)
    norm_mass = (r0_s * eval_fold_cfv(result.index, r1_s, ones)).sum(dim=1).clamp_min(1e-30)
    return 0.5 * (br0 + br1) / norm_mass
