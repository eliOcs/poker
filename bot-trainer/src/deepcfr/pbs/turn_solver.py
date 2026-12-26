"""GPU-batched depth-limited HU Turn PBS solver backed by CompactTurnCFVNet."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Protocol

import numpy as np
import torch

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
from .turn_cfv_net import CompactTurnCFVNet
from .turn_features import (
    TURN_CLUSTERS,
    TURN_COMBOS,
    extract_turn_combo_features,
    street_pair_tables,
)


class LeafValues(Protocol):
    """Values of the states where a street ends with both players still in."""

    def __call__(self, r0: torch.Tensor, r1: torch.Tensor, player: int) -> torch.Tensor:
        """The player's CFVs [L, B, N] in root pots, for both players' leaf reaches [L, B, N]."""
        ...


@dataclass(frozen=True, slots=True)
class TurnSolveResult:
    """Depth-limited DCFR+ solution for a batch of HU turn Public Belief States."""

    cfv_p0: torch.Tensor  # [B, 1128]
    cfv_p1: torch.Tensor  # [B, 1128]
    root_strategy: torch.Tensor  # [B, A_root, 1128]
    avg_strategies: dict[int, torch.Tensor]
    valid_mass: torch.Tensor  # [B]
    tree: RiverTree
    board_feats: torch.Tensor  # [B, 8]
    clusters: torch.Tensor  # [B, 1128]
    combo_feats: torch.Tensor  # [B, 1128, 14]


def _valid_opp_mass(opp: torch.Tensor) -> torch.Tensor:
    live_cards = math.isqrt(2 * opp.shape[-1]) + 1
    cc, ti, tj = street_pair_tables(live_cards, opp.device)
    card_sum = opp[..., cc].sum(dim=-1)
    return opp.sum(dim=-1, keepdim=True) - card_sum[..., ti] - card_sum[..., tj] + opp


def _encode_spr_torch(spr: torch.Tensor) -> torch.Tensor:
    return torch.stack(
        [
            torch.log1p(spr) / 3.5,
            spr / (1.0 + spr),
            1.0 / (1.0 + spr),
            spr.clamp_max(20.0) / 20.0,
        ],
        dim=-1,
    )


@torch.no_grad()
def _net_leaf_values(
    tree: RiverTree,
    spr: torch.Tensor,
    board_feats: torch.Tensor,
    clusters: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
    combo_feats: torch.Tensor,
) -> LeafValues:
    t_sd, bsz, n_combos = len(tree.showdown_ids), tree.batch_size, int(clusters.shape[1])
    sd_st = torch.stack([end_stakes(tree.nodes[nid]) for nid in tree.showdown_ids], dim=0)
    leaf_pot = 2.0 * sd_st
    leaf_spr = (spr[None, :] - (sd_st - 0.5)).clamp_min(0.0) / leaf_pot
    bf_exp = board_feats[None].expand(t_sd, -1, -1)
    ctx = torch.cat([bf_exp, _encode_spr_torch(leaf_spr)], dim=-1).reshape(t_sd * bsz, 12)
    leaf_clusters = clusters[None].expand(t_sd, -1, -1).reshape(t_sd * bsz, n_combos)
    combo_emb = None
    if leaf_net.emb_dim > 0:
        combo_emb = leaf_net.encode_board_combos(combo_feats, board_feats).repeat(t_sd, 1, 1)

    @torch.no_grad()
    def leaf_values(r0: torch.Tensor, r1: torch.Tensor, player: int) -> torch.Tensor:
        r0_flat, r1_flat = r0.reshape(t_sd * bsz, n_combos), r1.reshape(t_sd * bsz, n_combos)
        cfvs = eval_leaf_cfvs(leaf_net, ctx, r0_flat, r1_flat, leaf_clusters, combo_emb)
        return (leaf_pot.reshape(t_sd * bsz)[:, None] * cfvs[player]).view(t_sd, bsz, n_combos)

    return leaf_values


def street_ends(tree: RiverTree, leaf_values: LeafValues) -> EndValues:
    """Exact fold values, and `leaf_values` where the street ends with both players still in."""

    def values(r0: list[torch.Tensor], r1: list[torch.Tensor], player: int) -> Tables:
        opp_nodes = r1 if player == 0 else r0
        fold_opp = torch.stack([opp_nodes[nid] for nid in tree.fold_ids], dim=0)
        fold_st = torch.stack([end_stakes(tree.nodes[nid]) for nid in tree.fold_ids], dim=0)
        signs = torch.tensor(
            [1.0 if tree.nodes[nid].actor == player else -1.0 for nid in tree.fold_ids],
            dtype=fold_opp.dtype,
            device=fold_opp.device,
        )[:, None]
        folds = (signs * fold_st)[:, :, None] * _valid_opp_mass(fold_opp)
        r0_sd, r1_sd = (torch.stack([r[nid] for nid in tree.showdown_ids]) for r in (r0, r1))
        leaves = leaf_values(r0_sd, r1_sd, player)
        return dict(zip((*tree.fold_ids, *tree.showdown_ids), (*folds, *leaves), strict=True))

    return values


def eval_leaf_cfvs(
    leaf_net: CompactTurnCFVNet,
    ctx: torch.Tensor,
    r0: torch.Tensor,
    r1: torch.Tensor,
    clusters: torch.Tensor,
    combo_emb: torch.Tensor | None,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Both players' combo CFVs [B, N] in leaf pots, for unnormalized reaches at each leaf."""
    vo1, vo0 = _valid_opp_mass(r1), _valid_opp_mass(r0)
    s0 = r0.sum(dim=1, keepdim=True)
    s1 = r1.sum(dim=1, keepdim=True)
    uni = torch.full_like(r0, 1.0 / r0.shape[1])
    r0_n = torch.where(s0 > 1e-30, r0 / s0.clamp_min(1e-30), uni)
    r1_n = torch.where(s1 > 1e-30, r1 / s1.clamp_min(1e-30), uni)
    use_cw = (r0 * vo1).sum(dim=1, keepdim=True) > 1e-12 * s0 * s1
    w0 = torch.where(use_cw, r0 * vo1, r0_n)
    w1 = torch.where(use_cw, r1 * vo0, r1_n)

    def by_cluster(x: torch.Tensor) -> torch.Tensor:
        return x.new_zeros((x.shape[0], TURN_CLUSTERS)).scatter_add_(1, clusters, x)

    m0, m1 = by_cluster(r0_n), by_cluster(r1_n)
    if combo_emb is None:
        c0, c1 = leaf_net(ctx, m0, m1, by_cluster(w0), by_cluster(w1))
        return c0.gather(1, clusters) * vo1, c1.gather(1, clusters) * vo0
    v0, v1 = leaf_net.eval_combos(ctx, m0, m1, clusters, combo_emb, r0_n, r1_n, w0, w1)
    return v0 * vo1, v1 * vo0


def solve_street_pbs(
    board_feats: torch.Tensor,
    clusters: torch.Tensor,
    spr: torch.Tensor,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
    *,
    combo_feats: torch.Tensor,
    iters: int = 64,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 2,
    device: torch.device | None = None,
) -> TurnSolveResult:
    """Solve a batch of HU postflop street PBSs backed by a zero-sum CFV net."""
    dev = device if device is not None else spr.device
    n_combos = int(clusters.shape[1])
    net = leaf_net.to(dev).eval()
    bf_t = board_feats.to(dev, dtype=torch.float32)
    cl_t = clusters.to(dev, dtype=torch.long)
    cf_t = combo_feats.to(dev, dtype=torch.float32)
    spr_d = spr.to(dev, dtype=torch.float32)
    tree = build_river_tree(
        spr_d,
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=max_raises,
    )
    leaf = _net_leaf_values(tree, spr_d, bf_t, cl_t, net, cf_t)

    r0_raw = reach_p0.to(dev, dtype=torch.float32)
    r1_raw = reach_p1.to(dev, dtype=torch.float32)
    s0 = r0_raw.sum(dim=1, keepdim=True).clamp_min(1e-30)
    s1 = r1_raw.sum(dim=1, keepdim=True).clamp_min(1e-30)
    r0_s, r1_s = r0_raw / s0, r1_raw / s1
    roots = (r0_s, r1_s)

    ends = street_ends(tree, leaf)
    learned = start_learning(tree, n_combos)
    for t in range(1, iters + 1):
        for player in (0, 1):
            learn_street(tree, ends, learned, roots, player, t)

    avg_strats = average_strategies(tree, learned)
    cfv0 = eval_strategy(tree, ends, avg_strats, roots, 0) * s1
    cfv1 = eval_strategy(tree, ends, avg_strats, roots, 1) * s0
    valid_mass = (r0_raw * _valid_opp_mass(r1_raw)).sum(dim=1)
    return TurnSolveResult(
        cfv0, cfv1, avg_strats[0], avg_strats, valid_mass, tree, bf_t, cl_t, cf_t
    )


def street_exploitability(
    result: TurnSolveResult,
    spr: torch.Tensor,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
) -> torch.Tensor:
    """Compute depth-limited Nash exploitability (in pot fractions) for each street PBS."""
    dev = result.tree.device
    net = leaf_net.to(dev).eval()
    spr_d = spr.to(dev, dtype=torch.float32)
    pbs = (result.tree, spr_d, result.board_feats, result.clusters)
    leaf = _net_leaf_values(*pbs, net, result.combo_feats)
    r0_raw = reach_p0.to(dev, dtype=torch.float32)
    r1_raw = reach_p1.to(dev, dtype=torch.float32)
    r0_s = r0_raw / r0_raw.sum(dim=1, keepdim=True).clamp_min(1e-30)
    r1_s = r1_raw / r1_raw.sum(dim=1, keepdim=True).clamp_min(1e-30)
    return best_response_gain(result.tree, leaf, result.avg_strategies, r0_s, r1_s)


def best_response_gain(
    tree: RiverTree,
    leaf_values: LeafValues,
    strategies: dict[int, torch.Tensor],
    r0: torch.Tensor,
    r1: torch.Tensor,
) -> torch.Tensor:
    """Average pot fraction a best responder wins from the strategies, given the leaf values."""
    play = (tree, street_ends(tree, leaf_values), strategies, (r0, r1))
    br0, br1 = (eval_strategy(*play, player, best_response=True) for player in (0, 1))
    norm_mass = (r0 * _valid_opp_mass(r1)).sum(dim=1).clamp_min(1e-30)
    return 0.5 * ((r0 * br0).sum(dim=1) + (r1 * br1).sum(dim=1)) / norm_mass


def solve_turn_pbs(
    boards4: np.ndarray | torch.Tensor,
    spr: torch.Tensor,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
    *,
    iters: int = 64,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 2,
    device: torch.device | None = None,
) -> TurnSolveResult:
    """Solve a batch of HU turn PBSs with alternating DCFR+ backed by CompactTurnCFVNet."""
    if iters < 1:
        raise ValueError(f"iters must be >= 1, got {iters}")
    arr = (
        boards4.detach().cpu().numpy() if isinstance(boards4, torch.Tensor) else np.asarray(boards4)
    )
    if arr.ndim != 2 or arr.shape[1] != 4 or arr.shape[0] == 0:
        raise ValueError(f"Expected boards4 of shape [B, 4] with B > 0, got {arr.shape}")
    bsz = int(arr.shape[0])
    if reach_p0.shape != (bsz, TURN_COMBOS) or reach_p1.shape != (bsz, TURN_COMBOS):
        raise ValueError(f"Expected reach tensors of shape ({bsz}, {TURN_COMBOS})")

    feats_list = [extract_turn_combo_features(arr[b]) for b in range(bsz)]
    bf_t = torch.from_numpy(np.stack([f[0] for f in feats_list], axis=0))
    cl_t = torch.from_numpy(np.stack([f[1] for f in feats_list], axis=0))
    cf_t = torch.from_numpy(np.stack([f[2] for f in feats_list], axis=0))
    return solve_street_pbs(
        bf_t,
        cl_t,
        spr,
        reach_p0,
        reach_p1,
        leaf_net,
        combo_feats=cf_t,
        iters=iters,
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=max_raises,
        device=device,
    )


def turn_exploitability(
    result: TurnSolveResult,
    spr: torch.Tensor,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
) -> torch.Tensor:
    """Compute depth-limited Nash exploitability (in pot fractions) for each turn PBS."""
    return street_exploitability(result, spr, reach_p0, reach_p1, leaf_net)
