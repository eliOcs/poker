"""Exact card-compatible Bayes-conditioned on-policy PBS rollouts for ReBeL self-play."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch

from .flop_features import FLOP_LIVE_CARDS, FLOP_TO_TURN_IDX, flop_valid_opp_mass
from .flop_solver import solve_flop_pbs
from .preflop_cfv_net import PreflopCFVNet
from .preflop_oracle import (
    PREFLOP_COMBOS,
    expand_class_range,
    pf_to_flop_indices,
    preflop_valid_opp_mass,
)
from .preflop_solver import PREFLOP_DISJOINT_MATRIX, solve_preflop_pbs
from .river_solver import propagate_reaches
from .river_tree import RiverTree
from .turn_cfv_net import CompactTurnCFVNet
from .turn_features import NUM_CARDS, turn_valid_opp_mass
from .turn_solver import solve_turn_pbs

PostflopPBS = tuple[np.ndarray, float, np.ndarray, np.ndarray]
_PF_I, _PF_J = np.triu_indices(NUM_CARDS, k=1)
_FL_I, _FL_J = np.triu_indices(FLOP_LIVE_CARDS, k=1)


@dataclass(frozen=True, slots=True)
class OnPolicyBatch:
    """On-policy PBS states sampled along Preflop -> Flop -> Turn self-play trajectories."""

    preflop_pbs: list[tuple[float, np.ndarray, np.ndarray]]
    flop_pbs: list[PostflopPBS]
    turn_pbs: list[PostflopPBS]


def _legal_leaf_mask(tree: RiverTree) -> np.ndarray:
    reach = [torch.zeros(tree.batch_size, dtype=torch.bool, device=tree.device) for _ in tree.nodes]
    reach[0].fill_(True)
    for nid in tree.decision_ids:
        node = tree.nodes[nid]
        assert node.legal is not None
        for a, cid in enumerate(node.children):
            reach[cid] = reach[nid] & node.legal[:, a]
    return torch.stack([reach[n] for n in tree.showdown_ids], dim=1).detach().cpu().numpy()


def _joint_mass(r0: torch.Tensor, r1: torch.Tensor, street: int) -> torch.Tensor:
    if street == 0:
        disj = torch.as_tensor(PREFLOP_DISJOINT_MATRIX, dtype=r0.dtype, device=r0.device)
        return (r0 * (r1 @ disj)).sum(dim=1)
    vo1 = flop_valid_opp_mass(r1) if street == 1 else turn_valid_opp_mass(r1)
    return (r0 * vo1).sum(dim=1)


def _sample_leaves(
    tree: RiverTree,
    r0_n: list[torch.Tensor],
    r1_n: list[torch.Tensor],
    street: int,
    eps: float,
    rng: np.random.Generator,
) -> np.ndarray:
    legal = _legal_leaf_mask(tree)
    mass = np.stack(
        [_joint_mass(r0_n[n], r1_n[n], street).detach().cpu().numpy() for n in tree.showdown_ids],
        axis=1,
    ).astype(np.float64)
    chosen = np.empty(tree.batch_size, dtype=np.int64)
    for b, leg_b in enumerate(legal):
        row = np.where(leg_b, np.maximum(mass[b], 0.0), 0.0)
        tot, uni = float(row.sum()), leg_b.astype(np.float64) / float(leg_b.sum())
        probs = (1.0 - eps) * (row / tot if tot > 1e-18 else uni) + eps * uni
        chosen[b] = int(rng.choice(len(leg_b), p=probs / probs.sum()))
    return chosen


def _sample_conditioned_cards(
    r0: np.ndarray,
    r1: np.ndarray,
    pi: np.ndarray,
    pj: np.ndarray,
    n_live: int,
    n_draw: int,
    rng: np.random.Generator,
) -> np.ndarray:
    """Sample n_draw live card indices conditioned on a compatible (h0, h1) deal from (r0, r1)."""
    vo1 = (
        preflop_valid_opp_mass(torch.from_numpy(r1))
        if len(r0) == PREFLOP_COMBOS
        else flop_valid_opp_mass(torch.from_numpy(r1))
    ).numpy()
    w0 = np.maximum(r0 * vo1, 0.0).astype(np.float64)
    if float(w0.sum()) <= 1e-18:
        return np.sort(rng.choice(n_live, n_draw, replace=False)).astype(np.int32)
    c0 = int(rng.choice(len(r0), p=w0 / w0.sum()))
    a0, b0 = int(pi[c0]), int(pj[c0])
    disj = (pi != a0) & (pi != b0) & (pj != a0) & (pj != b0)
    w1 = np.where(disj, np.maximum(r1, 0.0), 0.0).astype(np.float64)
    c1 = int(rng.choice(len(r1), p=w1 / w1.sum()))
    blocked = {a0, b0, int(pi[c1]), int(pj[c1])}
    avail = np.array([k for k in range(n_live) if k not in blocked], dtype=np.int32)
    return np.sort(rng.choice(avail, n_draw, replace=False)).astype(np.int32)


def _norm_1d(arr: np.ndarray) -> np.ndarray:
    s = float(arr.sum())
    return (arr / s if s > 1e-18 else np.full_like(arr, 1.0 / len(arr))).astype(np.float32)


_ALL_IN_SPR_EPS = 1e-4


def _rem_spr(spr_in: float, sd_st: float) -> float:
    sn = (spr_in - (sd_st - 0.5)) / (2.0 * sd_st)
    return 0.0 if sn < _ALL_IN_SPR_EPS else sn


def _node_stake(tree: RiverTree, nid: int, b: int) -> float:
    st = tree.nodes[nid].stakes
    assert st is not None
    return float(st[b].item())


def _step_street(
    street_in: list[PostflopPBS],
    net: CompactTurnCFVNet,
    is_flop: bool,
    iters: int,
    eps: float,
    rng: np.random.Generator,
    dev: torch.device,
) -> list[PostflopPBS]:
    if not street_in:
        return []
    boards = np.stack([x[0] for x in street_in])
    sprs = torch.tensor([x[1] for x in street_in], dtype=torch.float32, device=dev)
    r0 = torch.from_numpy(np.stack([x[2] for x in street_in])).to(dev)
    r1 = torch.from_numpy(np.stack([x[3] for x in street_in])).to(dev)
    res = (solve_flop_pbs if is_flop else solve_turn_pbs)(
        boards, sprs, r0, r1, net, iters=iters, device=dev
    )
    r0_n = propagate_reaches(res.tree, res.avg_strategies, r0, 0)
    r1_n = propagate_reaches(res.tree, res.avg_strategies, r1, 1)
    leaf = _sample_leaves(res.tree, r0_n, r1_n, 1 if is_flop else 2, eps, rng)
    out: list[PostflopPBS] = []
    for b, (brd, spr_in, _, _) in enumerate(street_in):
        nid = res.tree.showdown_ids[int(leaf[b])]
        sn = _rem_spr(spr_in, _node_stake(res.tree, nid, b))
        r0_b = _norm_1d(r0_n[nid][b].detach().cpu().numpy())
        r1_b = _norm_1d(r1_n[nid][b].detach().cpu().numpy())
        out.append((brd, sn if is_flop else max(sn, 1e-3), r0_b, r1_b))
    return out


def collect_on_policy_pbs(
    turn_net: CompactTurnCFVNet,
    flop_net: CompactTurnCFVNet,
    preflop_net: PreflopCFVNet,
    *,
    num_episodes: int,
    explore_eps: float = 0.25,
    iters: int = 48,
    seed: int = 42,
    device: torch.device | None = None,
) -> OnPolicyBatch:
    """Roll out Preflop -> Flop -> Turn GPU subgames and collect on-policy PBSs."""
    if num_episodes < 1 or not (0.0 <= explore_eps <= 1.0):
        raise ValueError(f"Invalid num_episodes={num_episodes} or explore_eps={explore_eps}")
    dev = device if device is not None else torch.device("cpu")
    rng = np.random.default_rng(seed)
    stacks = np.exp(rng.uniform(np.log(10.0), np.log(200.0), size=num_episodes)).astype(np.float32)
    stacks[rng.random(num_episodes) < 0.35] = 200.0
    pf = solve_preflop_pbs(torch.from_numpy(stacks).to(dev), preflop_net, iters=iters, device=dev)
    pf_m0 = propagate_reaches(pf.tree, pf.avg_strategies, pf.m0_root, 0)
    pf_m1 = propagate_reaches(pf.tree, pf.avg_strategies, pf.m1_root, 1)
    pf_leaf = _sample_leaves(pf.tree, pf_m0, pf_m1, 0, explore_eps, rng)

    p0_pbs: list[tuple[float, np.ndarray, np.ndarray]] = []
    f_in: list[PostflopPBS] = []
    for b in range(num_episodes):
        nid = pf.tree.showdown_ids[int(pf_leaf[b])]
        c_call = _node_stake(pf.tree, nid, b)
        raw_spr = (float(stacks[b]) - c_call) / (2.0 * c_call)
        spr_f = 0.0 if raw_spr < _ALL_IN_SPR_EPS else raw_spr
        r0 = expand_class_range(_norm_1d(pf_m0[nid][b].detach().cpu().numpy()))
        r1 = expand_class_range(_norm_1d(pf_m1[nid][b].detach().cpu().numpy()))
        p0_pbs.append((spr_f, r0, r1))
        if spr_f > 0.0:
            b3 = _sample_conditioned_cards(r0, r1, _PF_I, _PF_J, NUM_CARDS, 3, rng)
            idx = pf_to_flop_indices(b3[None])[0]
            f_in.append((b3, spr_f, _norm_1d(r0[idx]), _norm_1d(r1[idx])))

    flop_pbs = _step_street(f_in, flop_net, True, iters, explore_eps, rng, dev)
    t_in: list[PostflopPBS] = []
    for b3, s, r0, r1 in flop_pbs:
        if s > 0.0:
            live = np.flatnonzero(~np.isin(np.arange(NUM_CARDS), b3)).astype(np.int32)
            tp = int(_sample_conditioned_cards(r0, r1, _FL_I, _FL_J, FLOP_LIVE_CARDS, 1, rng)[0])
            idx = FLOP_TO_TURN_IDX[tp]
            b4 = np.append(b3, live[tp]).astype(np.int32)
            t_in.append((b4, s, _norm_1d(r0[idx]), _norm_1d(r1[idx])))
    turn_pbs = _step_street(t_in, turn_net, False, iters, explore_eps, rng, dev)
    return OnPolicyBatch(p0_pbs, flop_pbs, turn_pbs)
