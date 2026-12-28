"""Board-amortized batched GPU Turn-End PBS oracle (exact 48 rivers) and dense DCFR+ helpers."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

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
from .turn_features import (
    NUM_CARDS,
    TURN_COMBOS,
    TURN_LIVE_CARDS,
    TURN_TO_RIVER_IDX,
    extract_turn_board_features,
    turn_valid_opp_mass,
)
from .turn_oracle import (
    RIVER_CHANCE_DENOM,
    TurnEndSolution,
    aggregate_cluster_targets,
    sample_diverse_range,
    save_pbs_dataset_npz,
)

StepCache = dict[tuple[object, ...], Callable[..., None]]
_TreeT = tuple[list[torch.Tensor], torch.Tensor, torch.Tensor, torch.Tensor]
_Cfg = tuple[int, tuple[float, ...], tuple[float, ...], int, torch.dtype, StepCache | None, bool]


@dataclass(frozen=True, slots=True)
class DenseTopology:
    """Static node layout of a single-street RiverTree, independent of board or SPR."""

    n_nodes: int
    dec_ids: tuple[int, ...]
    fold_ids: tuple[int, ...]
    sd_ids: tuple[int, ...]
    actors: tuple[int, ...]
    children: tuple[tuple[int, ...], ...]


def tree_topology(tree: RiverTree) -> DenseTopology:
    """Extract static node topology from a batched RiverTree."""
    dec = tree.decision_ids
    actors = tuple(tree.nodes[n].actor for n in dec)
    kids = tuple(tree.nodes[n].children for n in dec)
    return DenseTopology(len(tree.nodes), dec, tree.fold_ids, tree.showdown_ids, actors, kids)


def _stakes(tree: RiverTree, nid: int) -> torch.Tensor:
    st = tree.nodes[nid].stakes
    assert st is not None
    return st


def tree_tensors(tree: RiverTree, edt: torch.dtype) -> _TreeT:
    """Extract dense legal masks and player-signed fold/showdown stakes."""
    legals_f: list[torch.Tensor] = []
    for nid in tree.decision_ids:
        legal = tree.nodes[nid].legal
        assert legal is not None
        legals_f.append(legal[:, :, None].to(edt))
    fst = []
    for p in (0, 1):
        rows = [
            (1.0 if tree.nodes[n].actor == p else -1.0) * _stakes(tree, n) for n in tree.fold_ids
        ]
        fst.append(torch.stack(rows, dim=0).to(edt))
    sd_st = torch.stack([_stakes(tree, n) for n in tree.showdown_ids], dim=0)
    return legals_f, fst[0], fst[1], sd_st


def match_dense(
    weights: list[torch.Tensor], legals_f: list[torch.Tensor], edt: torch.dtype
) -> list[torch.Tensor]:
    """Regret-match every decision node in FP32 before casting strategies to eval_dtype."""
    out: list[torch.Tensor] = []
    for w, lf in zip(weights, legals_f, strict=True):
        lf32 = lf.float()
        pos = w.clamp_min(0.0) * lf32
        den = pos.sum(dim=1, keepdim=True)
        uni = lf32 / lf32.sum(dim=1, keepdim=True)
        out.append(torch.where(den > 1e-12, pos / den.clamp_min(1e-12), uni).to(edt))
    return out


def propagate_dense(
    topo: DenseTopology, strats: list[torch.Tensor], r0: torch.Tensor, r1: torch.Tensor
) -> tuple[list[torch.Tensor], list[torch.Tensor]]:
    """Propagate both players' reaches down all nodes of a single-street tree."""
    re0, re1 = [r0] * topo.n_nodes, [r1] * topo.n_nodes
    for i, nid in enumerate(topo.dec_ids):
        p0, p1, st = re0[nid], re1[nid], strats[i]
        for a, cid in enumerate(topo.children[i]):
            if topo.actors[i] == 0:
                re0[cid], re1[cid] = p0 * st[:, a, :], p1
            else:
                re0[cid], re1[cid] = p0, p1 * st[:, a, :]
    return re0, re1


def backward_dense(
    topo: DenseTopology,
    vals: list[torch.Tensor],
    strats: list[torch.Tensor],
    my_r: list[torch.Tensor],
    legals_f: list[torch.Tensor],
    player: int,
    update: tuple[list[torch.Tensor], list[torch.Tensor], torch.Tensor, torch.Tensor] | None,
) -> torch.Tensor:
    """Propagate CFVs upward and optionally apply in-place DCFR+ updates."""
    for i in range(len(topo.dec_ids) - 1, -1, -1):
        nid = topo.dec_ids[i]
        gains = torch.stack([vals[cid] for cid in topo.children[i]], dim=1)
        if topo.actors[i] != player:
            vals[nid] = gains.sum(dim=1)
            continue
        st = strats[i].float()
        v = (st * gains).sum(dim=1)
        vals[nid] = v
        if update is not None:
            regrets, sums, pos_disc, sum_w = update
            adv = (gains - v[:, None, :]) * legals_f[i].float()
            regrets[i].mul_(pos_disc).add_(adv).clamp_min_(0.0)
            sums[i].add_(my_r[nid].float()[:, None, :] * st * sum_w)
    return vals[0]


def get_step(
    cache: StepCache | None, key: tuple[object, ...], builder: Callable[[], Callable[..., None]]
) -> Callable[..., None]:
    """Fetch or build-and-cache a compiled DCFR+ step callable."""
    if cache is not None and key in cache:
        return cache[key]
    fn = builder()
    if cache is not None:
        cache[key] = fn
    return fn


def scatter_cfvs(
    s2n: torch.Tensor, c0: torch.Tensor, c1: torch.Tensor, k: int, n_combos: int, denom: float
) -> tuple[torch.Tensor, torch.Tensor]:
    """Scatter next-street runout CFVs back to current-street combo slots."""
    flat = s2n.reshape(-1)[None].expand(k, -1)
    out0 = torch.zeros((k, n_combos), dtype=torch.float32, device=c0.device)
    out1 = torch.zeros_like(out0)
    out0.scatter_add_(1, flat, c0.reshape(k, -1))
    out1.scatter_add_(1, flat, c1.reshape(k, -1))
    return out0 / denom, out1 / denom


def sample_spr_batch(
    rng: np.random.Generator, spots: int, min_spr: float, max_spr: float, n_all_in: int
) -> np.ndarray:
    """Sample `spots` SPRs containing exactly `n_all_in` zeros and `spots - n_all_in` positive SPRs."""
    u = rng.uniform(np.log(min_spr), np.log(max_spr), size=spots - n_all_in)
    return np.concatenate([np.zeros(n_all_in, dtype=np.float32), np.exp(u).astype(np.float32)])


def _river_terminals(
    topo: DenseTopology,
    opp_r: list[torch.Tensor],
    fst: torch.Tensor,
    sd_st: torch.Tensor,
    idx48: RiverBoardIndex,
) -> list[torch.Tensor]:
    f_opp = torch.stack([opp_r[n] for n in topo.fold_ids])
    s_opp = torch.stack([opp_r[n] for n in topo.sd_ids])
    f_b, f_s = f_opp.reshape(-1, TURN_LIVE_CARDS, RIVER_COMBOS), fst.reshape(-1, TURN_LIVE_CARDS)
    s_b, s_s = s_opp.reshape(-1, TURN_LIVE_CARDS, RIVER_COMBOS), sd_st.reshape(-1, TURN_LIVE_CARDS)
    folds = eval_fold_cfv(idx48, f_b, f_s).view_as(f_opp)
    sds = eval_showdown_cfv(idx48, s_b, s_s).view_as(s_opp)
    vals: list[torch.Tensor] = [folds[0].float()] * topo.n_nodes
    for j, nid in enumerate(topo.fold_ids):
        vals[nid] = folds[j].float()
    for j, nid in enumerate(topo.sd_ids):
        vals[nid] = sds[j].float()
    return vals


def _make_river_step(topo: DenseTopology, edt: torch.dtype, comp: bool) -> Callable[..., None]:
    def step_both(
        regrets: list[torch.Tensor],
        sums: list[torch.Tensor],
        roots: tuple[torch.Tensor, torch.Tensor],
        weights: tuple[torch.Tensor, torch.Tensor],
        tree_t: _TreeT,
        idx48: RiverBoardIndex,
    ) -> None:
        r0_s, r1_s = roots
        pos_disc, sum_w = weights
        lf, fst0, fst1, sd_st = tree_t
        for player, fst in ((0, fst0), (1, fst1)):
            strats = match_dense(regrets, lf, edt)
            re0, re1 = propagate_dense(topo, strats, r0_s, r1_s)
            opp_r, my_r = (re1, re0) if player == 0 else (re0, re1)
            vals = _river_terminals(topo, opp_r, fst, sd_st, idx48)
            backward_dense(topo, vals, strats, my_r, lf, player, (regrets, sums, pos_disc, sum_w))

    return torch.compile(step_both) if comp else step_both


def _solve_turn_played(
    idx48: RiverBoardIndex,
    t2r: torch.Tensor,
    sprs: np.ndarray,
    r0: torch.Tensor,
    r1: torch.Tensor,
    cfg: _Cfg,
) -> tuple[torch.Tensor, torch.Tensor]:
    iters, bet_f, raise_f, mr, edt, cache, comp = cfg
    dev, n_pl = r0.device, int(sprs.shape[0])
    spr_t = torch.as_tensor(sprs, dtype=torch.float32, device=dev)
    spr_r = spr_t[:, None].expand(n_pl, TURN_LIVE_CARDS).reshape(-1)
    tree = build_river_tree(spr_r, bet_fractions=bet_f, raise_fractions=raise_f, max_raises=mr)
    topo = tree_topology(tree)
    s2o = idx48.sorted_to_orig[None].expand(n_pl, -1, -1).reshape(-1, RIVER_COMBOS)
    o2s = idx48.orig_to_sorted[None].expand(n_pl, -1, -1).reshape(-1, RIVER_COMBOS)
    r0_raw = r0[:, t2r].reshape(-1, RIVER_COMBOS).gather(1, s2o)
    r1_raw = r1[:, t2r].reshape(-1, RIVER_COMBOS).gather(1, s2o)
    s0 = r0_raw.sum(1, keepdim=True).clamp_min(1e-30)
    s1 = r1_raw.sum(1, keepdim=True).clamp_min(1e-30)
    roots = ((r0_raw / s0).to(edt), (r1_raw / s1).to(edt))
    lf, fst0, fst1, sd_st = tree_tensors(tree, edt)
    tree_t: _TreeT = (lf, fst0, fst1, sd_st.to(edt))
    key = ("river", n_pl, bet_f, raise_f, mr, edt, comp)
    step_fn = get_step(cache, key, lambda: _make_river_step(topo, edt, comp))
    bsz = n_pl * TURN_LIVE_CARDS
    regrets = [torch.zeros((bsz, m.shape[1], RIVER_COMBOS), device=dev) for m in lf]
    sums = [torch.zeros_like(r) for r in regrets]
    for t in range(1, iters + 1):
        pd = torch.tensor((t**1.5) / (t**1.5 + 1.0), device=dev)
        step_fn(regrets, sums, roots, (pd, torch.tensor(float(t**2), device=dev)), tree_t, idx48)
    avg = match_dense(sums, lf, edt)
    re0, re1 = propagate_dense(topo, avg, roots[0], roots[1])
    t0 = _river_terminals(topo, re1, fst0, tree_t[3], idx48)
    t1 = _river_terminals(topo, re0, fst1, tree_t[3], idx48)
    v0 = backward_dense(topo, t0, avg, re0, lf, 0, None)
    v1 = backward_dense(topo, t1, avg, re1, lf, 1, None)
    c0, c1 = (v0 * s1).gather(1, o2s), (v1 * s0).gather(1, o2s)
    return scatter_cfvs(t2r, c0, c1, n_pl, TURN_COMBOS, RIVER_CHANCE_DENOM)


@torch.no_grad()
def solve_turn_end_batch(
    board4: np.ndarray,
    sprs: np.ndarray,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    *,
    iters: int = 64,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 2,
    device: torch.device | None = None,
    eval_dtype: torch.dtype = torch.float32,
    step_cache: StepCache | None = None,
    compile_step: bool = False,
) -> list[TurnEndSolution]:
    """Solve K Turn-End PBS spots sharing one 4-card board and one 48-river index."""
    b4 = np.asarray(board4, dtype=np.int32).reshape(-1)
    spr_arr = np.asarray(sprs, dtype=np.float32).reshape(-1)
    k = int(spr_arr.shape[0])
    bad_shape = reach_p0.shape != (k, TURN_COMBOS) or reach_p1.shape != (k, TURN_COMBOS)
    if k < 1 or bad_shape or bool(np.any(spr_arr < 0.0)):
        raise ValueError(f"Invalid batch args: K={k}, shapes=({reach_p0.shape}, {reach_p1.shape})")
    dev = device if device is not None else reach_p0.device
    board_feats, clusters = extract_turn_board_features(b4)
    live_mask = np.ones(NUM_CARDS, dtype=bool)
    live_mask[b4] = False
    boards5 = np.empty((TURN_LIVE_CARDS, 5), dtype=np.int32)
    boards5[:, :4], boards5[:, 4] = b4, np.flatnonzero(live_mask).astype(np.int32)
    idx48 = build_river_board_index(boards5, device=dev)
    t2r = torch.as_tensor(TURN_TO_RIVER_IDX, dtype=torch.long, device=dev)
    r0, r1 = reach_p0.to(dev, dtype=torch.float32), reach_p1.to(dev, dtype=torch.float32)
    cfv0_all = torch.zeros((k, TURN_COMBOS), device=dev)
    cfv1_all = torch.zeros((k, TURN_COMBOS), device=dev)

    ai_idx, pl_idx = np.flatnonzero(spr_arr == 0.0), np.flatnonzero(spr_arr > 0.0)
    if ai_idx.shape[0] > 0:
        n_ai, ai_t = int(ai_idx.shape[0]), torch.as_tensor(ai_idx, dtype=torch.long, device=dev)
        s2o = idx48.sorted_to_orig[None].expand(n_ai, -1, -1)
        o2s = idx48.orig_to_sorted[None].expand(n_ai, -1, -1)
        half = torch.full((n_ai, TURN_LIVE_CARDS), 0.5, device=dev)
        rc0 = eval_showdown_cfv(idx48, r1[ai_t][:, t2r].gather(2, s2o), half).gather(2, o2s)
        rc1 = eval_showdown_cfv(idx48, r0[ai_t][:, t2r].gather(2, s2o), half).gather(2, o2s)
        c0, c1 = scatter_cfvs(t2r, rc0, rc1, n_ai, TURN_COMBOS, RIVER_CHANCE_DENOM)
        cfv0_all[ai_t], cfv1_all[ai_t] = c0, c1
    if pl_idx.shape[0] > 0:
        pl_t = torch.as_tensor(pl_idx, dtype=torch.long, device=dev)
        cfg: _Cfg = (
            iters,
            bet_fractions,
            raise_fractions,
            max_raises,
            eval_dtype,
            step_cache,
            compile_step,
        )
        c0, c1 = _solve_turn_played(idx48, t2r, spr_arr[pl_idx], r0[pl_t], r1[pl_t], cfg)
        cfv0_all[pl_t], cfv1_all[pl_t] = c0, c1

    vo1, vo0 = turn_valid_opp_mass(r1), turn_valid_opp_mass(r0)
    out: list[TurnEndSolution] = []
    for i in range(k):
        m0, v0 = aggregate_cluster_targets(r0[i], cfv0_all[i], vo1[i], clusters)
        m1, v1 = aggregate_cluster_targets(r1[i], cfv1_all[i], vo0[i], clusters)
        out.append(TurnEndSolution(cfv0_all[i], cfv1_all[i], board_feats, clusters, m0, m1, v0, v1))
    return out


def generate_turn_pbs_dataset_batched(
    out_path: Path,
    *,
    num_samples: int,
    spots_per_board: int = 32,
    iters: int = 64,
    max_raises: int = 2,
    min_spr: float = 0.15,
    max_spr: float = 60.0,
    all_in_frac: float = 0.1,
    seed: int = 42,
    device: torch.device | None = None,
    eval_dtype: torch.dtype = torch.float32,
    compile_step: bool = False,
) -> Path:
    """Generate an exact 48-river Turn-End PBS dataset using board-amortized GPU batching."""
    bad = num_samples < 1 or spots_per_board < 1 or min_spr <= 0.0 or max_spr < min_spr
    if bad or not (0.0 <= all_in_frac <= 1.0):
        raise ValueError("Invalid batched turn dataset arguments")
    dev = device if device is not None else torch.device("cpu")
    rng, cache = np.random.default_rng(seed), {}
    records: list[tuple[np.ndarray, float, np.ndarray, np.ndarray, TurnEndSolution]] = []
    while len(records) < num_samples:
        start = len(records)
        batch_k = min(spots_per_board, num_samples - start)
        n_ai = round((start + batch_k) * all_in_frac) - round(start * all_in_frac)
        b4 = np.sort(rng.choice(NUM_CARDS, 4, replace=False)).astype(np.int32)
        _, cl = extract_turn_board_features(b4)
        sprs = sample_spr_batch(rng, batch_k, min_spr, max_spr, n_ai)
        r0 = np.stack([sample_diverse_range(rng, cl) for _ in range(batch_k)])
        r1 = np.stack([sample_diverse_range(rng, cl) for _ in range(batch_k)])
        sols = solve_turn_end_batch(
            b4,
            sprs,
            torch.from_numpy(r0),
            torch.from_numpy(r1),
            iters=iters,
            max_raises=max_raises,
            device=dev,
            eval_dtype=eval_dtype,
            step_cache=cache,
            compile_step=compile_step,
        )
        records.extend((b4, float(sprs[i]), r0[i], r1[i], s) for i, s in enumerate(sols))
    return save_pbs_dataset_npz(out_path, records)
