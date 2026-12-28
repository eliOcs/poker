"""Board-amortized batched GPU Flop-End PBS oracle backed by CompactTurnCFVNet."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import numpy as np
import torch

from .batched_turn_oracle import (
    DenseTopology,
    StepCache,
    backward_dense,
    get_step,
    match_dense,
    propagate_dense,
    sample_spr_batch,
    scatter_cfvs,
    tree_tensors,
    tree_topology,
)
from .flop_features import (
    FLOP_COMBOS,
    FLOP_LIVE_CARDS,
    FLOP_TO_TURN_IDX,
    extract_flop_board_features,
    flop_valid_opp_mass,
)
from .flop_oracle import TURN_CHANCE_DENOM, FlopEndSolution
from .river_tree import build_river_tree
from .turn_cfv_net import CompactTurnCFVNet, load_turn_cfv_bin, project_zero_sum
from .turn_features import (
    COMBO_DYN_BLOCKER_DIM,
    NUM_CARDS,
    TURN_CLUSTERS,
    TURN_COMBOS,
    TURN_LIVE_CARDS,
    encode_spr_features,
    extract_turn_combo_features,
    street_pair_tables,
)
from .turn_oracle import aggregate_cluster_targets, sample_diverse_range, save_pbs_dataset_npz

_BoardCtx = tuple[
    torch.Tensor, torch.Tensor, torch.Tensor | None, torch.Tensor, torch.Tensor, torch.Tensor
]
_TreeT = tuple[list[torch.Tensor], torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]
_Cfg = tuple[int, tuple[float, ...], tuple[float, ...], int, torch.dtype, StepCache | None, bool]


def _turn_card_mat(dev: torch.device, dt: torch.dtype) -> torch.Tensor:
    _, ti, tj = street_pair_tables(TURN_LIVE_CARDS, dev)
    mat = torch.zeros((TURN_COMBOS, TURN_LIVE_CARDS), dtype=dt, device=dev)
    ar = torch.arange(TURN_COMBOS, device=dev)
    mat[ar, ti], mat[ar, tj] = 1.0, 1.0
    return mat


def _valid_opp_gemm(
    opp: torch.Tensor, m_card: torch.Tensor, ti: torch.Tensor, tj: torch.Tensor
) -> torch.Tensor:
    cs = opp @ m_card
    return opp.sum(dim=-1, keepdim=True) - cs[..., ti] - cs[..., tj] + opp


def _eval_turn_leaves_gemm(
    net: CompactTurnCFVNet,
    ctx: torch.Tensor,
    r0_sd: torch.Tensor,
    r1_sd: torch.Tensor,
    bctx: _BoardCtx,
    edt: torch.dtype,
) -> tuple[torch.Tensor, torch.Tensor]:
    cl49, c_mat, emb49, m_card, ti, tj = bctx
    bsz_all, m_rows = r0_sd.shape[0], r0_sd.shape[0] // FLOP_LIVE_CARDS
    r0_f, r1_f = r0_sd.float(), r1_sd.float()
    vo1 = _valid_opp_gemm(r1_sd, m_card, ti, tj).float()
    vo0 = _valid_opp_gemm(r0_sd, m_card, ti, tj).float()
    s0, s1 = r0_f.sum(dim=1, keepdim=True), r1_f.sum(dim=1, keepdim=True)
    r0_n = torch.where(s0 > 1e-12, r0_f / s0.clamp_min(1e-12), 1.0 / TURN_COMBOS)
    r1_n = torch.where(s1 > 1e-12, r1_f / s1.clamp_min(1e-12), 1.0 / TURN_COMBOS)
    use_cw = (r0_f * vo1).sum(dim=1, keepdim=True) > 1e-12 * s0 * s1
    w0, w1 = torch.where(use_cw, r0_f * vo1, r0_n), torch.where(use_cw, r1_f * vo0, r1_n)

    def to_cl(r_n: torch.Tensor) -> torch.Tensor:
        b = r_n.to(edt).view(m_rows, FLOP_LIVE_CARDS, TURN_COMBOS).transpose(0, 1)
        return torch.bmm(b, c_mat).transpose(0, 1).reshape(bsz_all, TURN_CLUSTERS)

    m0, m1 = to_cl(r0_n), to_cl(r1_n)
    with torch.amp.autocast(ctx.device.type, dtype=edt, enabled=(edt != torch.float32)):
        h1 = net.trunk(ctx, m0, m1)
        cl0, cl1 = net.head(h1).split(TURN_CLUSTERS, dim=1)
        cl_exp = cl49[None].expand(m_rows, -1, -1)

        def gather_cl(cv: torch.Tensor) -> torch.Tensor:
            v = cv.view(m_rows, FLOP_LIVE_CARDS, TURN_CLUSTERS).gather(2, cl_exp)
            return v.reshape(bsz_all, TURN_COMBOS)

        if emb49 is None:
            v0, v1 = project_zero_sum(gather_cl(cl0).float(), gather_cl(cl1).float(), w0, w1)
            return v0 * vo1, v1 * vo0
        wp0, wp1 = net.head_w(h1).chunk(2, dim=1)
        tier_exp = (cl49 >> 4)[None].expand(m_rows, -1, -1)

        def combo_vals(cv: torch.Tensor, wp: torch.Tensor, r_opp: torch.Tensor) -> torch.Tensor:
            w_emb, w_blk = wp.split((net.emb_dim, COMBO_DYN_BLOCKER_DIM), dim=1)
            wb = w_emb.view(m_rows, FLOP_LIVE_CARDS, net.emb_dim).permute(1, 2, 0)
            static = torch.bmm(emb49, wb).permute(2, 0, 1).reshape(bsz_all, TURN_COMBOS)
            tw_all = (w_blk[:, :1] + w_blk[:, 1:].flip(1)).view(m_rows, FLOP_LIVE_CARDS, 4)
            tw = tw_all.gather(2, tier_exp).reshape(bsz_all, TURN_COMBOS)
            x = r_opp.to(tw.dtype) * tw
            cs = x @ m_card.to(tw.dtype)
            return gather_cl(cv) + static + (cs[..., ti] + cs[..., tj] - x)

        v0, v1 = project_zero_sum(
            combo_vals(cl0, wp0, r1_n).float(), combo_vals(cl1, wp1, r0_n).float(), w0, w1
        )
    return v0 * vo1, v1 * vo0


def _flop_terminals(
    topo: DenseTopology,
    net: CompactTurnCFVNet,
    re0: list[torch.Tensor],
    re1: list[torch.Tensor],
    player: int,
    fst: torch.Tensor,
    ctx: torch.Tensor,
    leaf_pot: torch.Tensor,
    bctx: _BoardCtx,
    edt: torch.dtype,
) -> list[torch.Tensor]:
    _, _, _, m_card, ti, tj = bctx
    opp_r = re1 if player == 0 else re0
    f_opp = torch.stack([opp_r[n] for n in topo.fold_ids])
    folds = (fst[:, :, None] * _valid_opp_gemm(f_opp, m_card, ti, tj)).float()
    r0_sd = torch.stack([re0[n] for n in topo.sd_ids]).reshape(-1, TURN_COMBOS)
    r1_sd = torch.stack([re1[n] for n in topo.sd_ids]).reshape(-1, TURN_COMBOS)
    v0, v1 = _eval_turn_leaves_gemm(net, ctx, r0_sd, r1_sd, bctx, edt)
    leaves = (leaf_pot * (v0 if player == 0 else v1)).view(len(topo.sd_ids), -1, TURN_COMBOS)
    vals: list[torch.Tensor] = [folds[0]] * topo.n_nodes
    for j, nid in enumerate(topo.fold_ids):
        vals[nid] = folds[j]
    for j, nid in enumerate(topo.sd_ids):
        vals[nid] = leaves[j]
    return vals


def _make_flop_step(
    topo: DenseTopology, net: CompactTurnCFVNet, edt: torch.dtype, comp: bool
) -> Callable[..., None]:
    def step_both(
        regrets: list[torch.Tensor],
        sums: list[torch.Tensor],
        roots: tuple[torch.Tensor, torch.Tensor],
        weights: tuple[torch.Tensor, torch.Tensor],
        tree_t: _TreeT,
        bctx: _BoardCtx,
    ) -> None:
        r0_s, r1_s = roots
        pos_disc, sum_w = weights
        lf, fst0, fst1, ctx, leaf_pot = tree_t
        for player, fst in ((0, fst0), (1, fst1)):
            strats = match_dense(regrets, lf, edt)
            re0, re1 = propagate_dense(topo, strats, r0_s, r1_s)
            my_r = re0 if player == 0 else re1
            vals = _flop_terminals(topo, net, re0, re1, player, fst, ctx, leaf_pot, bctx, edt)
            backward_dense(topo, vals, strats, my_r, lf, player, (regrets, sums, pos_disc, sum_w))

    return torch.compile(step_both) if comp else step_both


def _spr_feats(spr: torch.Tensor) -> torch.Tensor:
    s1 = 1.0 + spr
    return torch.stack([torch.log1p(spr) / 3.5, spr / s1, 1.0 / s1, spr.clamp_max(20.0) / 20.0], -1)


def _solve_flop_played(
    net: CompactTurnCFVNet,
    bf49: torch.Tensor,
    bctx: _BoardCtx,
    f2t: torch.Tensor,
    sprs: np.ndarray,
    r0: torch.Tensor,
    r1: torch.Tensor,
    cfg: _Cfg,
) -> tuple[torch.Tensor, torch.Tensor]:
    iters, bet_f, raise_f, mr, edt, cache, comp = cfg
    dev, n_pl = r0.device, int(sprs.shape[0])
    spr_t = torch.as_tensor(sprs, dtype=torch.float32, device=dev)[:, None]
    spr_f = spr_t.expand(n_pl, FLOP_LIVE_CARDS).reshape(-1)
    tree = build_river_tree(spr_f, bet_fractions=bet_f, raise_fractions=raise_f, max_raises=mr)
    topo = tree_topology(tree)
    r0_raw, r1_raw = r0[:, f2t].reshape(-1, TURN_COMBOS), r1[:, f2t].reshape(-1, TURN_COMBOS)
    s0 = r0_raw.sum(1, keepdim=True).clamp_min(1e-30)
    s1 = r1_raw.sum(1, keepdim=True).clamp_min(1e-30)
    roots = ((r0_raw / s0).to(edt), (r1_raw / s1).to(edt))
    lf, fst0, fst1, sd_st = tree_tensors(tree, edt)
    leaf_pot = (2.0 * sd_st).reshape(-1, 1)
    leaf_spr = ((spr_f[None, :] - (sd_st - 0.5)).clamp_min(0.0) / (2.0 * sd_st)).reshape(-1)
    bf_exp = bf49[None, None].expand(len(topo.sd_ids), n_pl, -1, -1).reshape(-1, 8)
    ctx = torch.cat([bf_exp, _spr_feats(leaf_spr)], dim=-1).to(edt)
    key = ("flop", id(net), n_pl, bet_f, raise_f, mr, edt, comp)
    step_fn = get_step(cache, key, lambda: _make_flop_step(topo, net, edt, comp))
    tree_t: _TreeT = (lf, fst0, fst1, ctx, leaf_pot)
    bsz = n_pl * FLOP_LIVE_CARDS
    regrets = [torch.zeros((bsz, m.shape[1], TURN_COMBOS), device=dev) for m in lf]
    sums = [torch.zeros_like(r) for r in regrets]
    for t in range(1, iters + 1):
        pd = torch.tensor((t**1.5) / (t**1.5 + 1.0), device=dev)
        step_fn(regrets, sums, roots, (pd, torch.tensor(float(t**2), device=dev)), tree_t, bctx)
    avg = match_dense(sums, lf, edt)
    re0, re1 = propagate_dense(topo, avg, roots[0], roots[1])
    t0 = _flop_terminals(topo, net, re0, re1, 0, fst0, ctx, leaf_pot, bctx, edt)
    t1 = _flop_terminals(topo, net, re0, re1, 1, fst1, ctx, leaf_pot, bctx, edt)
    v0 = backward_dense(topo, t0, avg, re0, lf, 0, None)
    v1 = backward_dense(topo, t1, avg, re1, lf, 1, None)
    return scatter_cfvs(f2t, v0 * s1, v1 * s0, n_pl, FLOP_COMBOS, TURN_CHANCE_DENOM)


def _prepare_flop_ctx(
    b3: np.ndarray, net: CompactTurnCFVNet, dev: torch.device, edt: torch.dtype
) -> tuple[torch.Tensor, _BoardCtx]:
    live_mask = np.ones(NUM_CARDS, dtype=bool)
    live_mask[b3] = False
    boards4 = np.empty((FLOP_LIVE_CARDS, 4), dtype=np.int32)
    boards4[:, :3], boards4[:, 3] = b3, np.flatnonzero(live_mask).astype(np.int32)
    feats49 = [extract_turn_combo_features(boards4[b]) for b in range(FLOP_LIVE_CARDS)]
    bf49 = torch.from_numpy(np.stack([f[0] for f in feats49])).to(dev, dtype=torch.float32)
    cl49 = torch.from_numpy(np.stack([f[1] for f in feats49])).to(dev, dtype=torch.long)
    cf49 = torch.from_numpy(np.stack([f[2] for f in feats49])).to(dev, dtype=torch.float32)
    c_mat = torch.zeros((FLOP_LIVE_CARDS, TURN_COMBOS, TURN_CLUSTERS), dtype=edt, device=dev)
    c_mat.scatter_(2, cl49[:, :, None], 1.0)
    emb49 = net.encode_board_combos(cf49, bf49).to(edt) if net.emb_dim > 0 else None
    _, ti, tj = street_pair_tables(TURN_LIVE_CARDS, dev)
    return bf49, (cl49, c_mat, emb49, _turn_card_mat(dev, edt), ti, tj)


@torch.no_grad()
def solve_flop_end_batch(
    board3: np.ndarray,
    sprs: np.ndarray,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    turn_leaf_net: CompactTurnCFVNet,
    *,
    iters: int = 64,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 2,
    device: torch.device | None = None,
    eval_dtype: torch.dtype = torch.float32,
    step_cache: StepCache | None = None,
    compile_step: bool = False,
) -> list[FlopEndSolution]:
    """Solve K Flop-End PBS spots sharing one 3-card board and 49 precomputed turn features."""
    b3 = np.asarray(board3, dtype=np.int32).reshape(-1)
    spr_arr = np.asarray(sprs, dtype=np.float32).reshape(-1)
    k = int(spr_arr.shape[0])
    bad_shape = reach_p0.shape != (k, FLOP_COMBOS) or reach_p1.shape != (k, FLOP_COMBOS)
    if k < 1 or bad_shape or bool(np.any(spr_arr < 0.0)):
        raise ValueError(
            f"Invalid flop batch args: K={k}, shapes=({reach_p0.shape}, {reach_p1.shape})"
        )
    dev = device if device is not None else reach_p0.device
    edt = eval_dtype
    net = turn_leaf_net.to(dev).eval()
    board_feats, clusters = extract_flop_board_features(b3)
    bf49, bctx = _prepare_flop_ctx(b3, net, dev, edt)
    f2t = torch.as_tensor(FLOP_TO_TURN_IDX, dtype=torch.long, device=dev)
    r0, r1 = reach_p0.to(dev, dtype=torch.float32), reach_p1.to(dev, dtype=torch.float32)
    cfv0_all = torch.zeros((k, FLOP_COMBOS), device=dev)
    cfv1_all = torch.zeros((k, FLOP_COMBOS), device=dev)

    ai_idx, pl_idx = np.flatnonzero(spr_arr == 0.0), np.flatnonzero(spr_arr > 0.0)
    if ai_idx.shape[0] > 0:
        n_ai, ai_t = int(ai_idx.shape[0]), torch.as_tensor(ai_idx, dtype=torch.long, device=dev)
        spr0 = torch.from_numpy(encode_spr_features(0.0)).to(dev, dtype=torch.float32)
        s0_e = spr0[None, None].expand(n_ai, FLOP_LIVE_CARDS, -1)
        ctx_ai = torch.cat([bf49[None].expand(n_ai, -1, -1), s0_e], -1).reshape(-1, 12).to(edt)
        r0_ai = r0[ai_t][:, f2t].reshape(-1, TURN_COMBOS).to(edt)
        r1_ai = r1[ai_t][:, f2t].reshape(-1, TURN_COMBOS).to(edt)
        tc0, tc1 = _eval_turn_leaves_gemm(net, ctx_ai, r0_ai, r1_ai, bctx, edt)
        c0, c1 = scatter_cfvs(f2t, tc0, tc1, n_ai, FLOP_COMBOS, TURN_CHANCE_DENOM)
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
        c0, c1 = _solve_flop_played(net, bf49, bctx, f2t, spr_arr[pl_idx], r0[pl_t], r1[pl_t], cfg)
        cfv0_all[pl_t], cfv1_all[pl_t] = c0, c1

    vo1, vo0 = flop_valid_opp_mass(r1), flop_valid_opp_mass(r0)
    out: list[FlopEndSolution] = []
    for i in range(k):
        m0, v0 = aggregate_cluster_targets(r0[i], cfv0_all[i], vo1[i], clusters)
        m1, v1 = aggregate_cluster_targets(r1[i], cfv1_all[i], vo0[i], clusters)
        out.append(FlopEndSolution(cfv0_all[i], cfv1_all[i], board_feats, clusters, m0, m1, v0, v1))
    return out


def generate_flop_pbs_dataset_batched(
    out_path: Path,
    turn_net_path: Path,
    *,
    num_samples: int,
    spots_per_board: int = 16,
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
    """Generate a 49-turn Flop-End PBS dataset using board-amortized GPU batching."""
    bad = num_samples < 1 or spots_per_board < 1 or min_spr <= 0.0 or max_spr < min_spr
    if bad or not (0.0 <= all_in_frac <= 1.0):
        raise ValueError("Invalid batched flop dataset arguments")
    dev = device if device is not None else torch.device("cpu")
    turn_net = load_turn_cfv_bin(turn_net_path).to(dev).eval()
    rng, cache = np.random.default_rng(seed), {}
    records: list[tuple[np.ndarray, float, np.ndarray, np.ndarray, FlopEndSolution]] = []
    while len(records) < num_samples:
        start = len(records)
        batch_k = min(spots_per_board, num_samples - start)
        n_ai = round((start + batch_k) * all_in_frac) - round(start * all_in_frac)
        b3 = np.sort(rng.choice(NUM_CARDS, 3, replace=False)).astype(np.int32)
        _, cl = extract_flop_board_features(b3)
        sprs = sample_spr_batch(rng, batch_k, min_spr, max_spr, n_ai)
        r0 = np.stack([sample_diverse_range(rng, cl) for _ in range(batch_k)])
        r1 = np.stack([sample_diverse_range(rng, cl) for _ in range(batch_k)])
        sols = solve_flop_end_batch(
            b3,
            sprs,
            torch.from_numpy(r0),
            torch.from_numpy(r1),
            turn_net,
            iters=iters,
            max_raises=max_raises,
            device=dev,
            eval_dtype=eval_dtype,
            step_cache=cache,
            compile_step=compile_step,
        )
        records.extend((b3, float(sprs[i]), r0[i], r1[i], s) for i, s in enumerate(sols))
    return save_pbs_dataset_npz(out_path, records)
