"""Differentiable continuous bet-size optimization over zero-sum PBS CFV networks."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch
import torch.nn.functional as F

from .flop_features import FLOP_LIVE_CARDS, extract_flop_board_features, flop_valid_opp_mass
from .river_tree import NEAR_ALL_IN_FRAC
from .turn_cfv_net import CompactTurnCFVNet
from .turn_features import (
    TURN_CLUSTERS,
    TURN_LIVE_CARDS,
    extract_turn_board_features,
    turn_valid_opp_mass,
)
from .turn_solver import TurnSolveResult, solve_street_pbs


@dataclass(frozen=True, slots=True)
class ContinuousBetResult:
    """Result of differentiable continuous bet-size search for one PBS."""

    best_frac: float
    best_objective: float
    candidate_fracs: tuple[float, ...]
    candidate_scores: tuple[float, ...]


@dataclass(frozen=True, slots=True)
class ContinuousSizingSolveResult:
    """Comparison of fixed-size base subgame vs autograd continuous-sizing expanded subgame."""

    base_result: TurnSolveResult
    expanded_result: TurnSolveResult
    optimal_bet_frac: float
    base_ev_p0: float
    expanded_ev_p0: float
    ev_gain_pot: float


def _street_valid_opp(reach: torch.Tensor, live_cards: int) -> torch.Tensor:
    return (
        flop_valid_opp_mass(reach) if live_cards == FLOP_LIVE_CARDS else turn_valid_opp_mass(reach)
    )


def _eval_leaf_values(
    ctx: torch.Tensor,
    cl_k: torch.Tensor,
    r_act_k: torch.Tensor,
    r_call: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
    live_cards: int,
    actor: int,
) -> tuple[torch.Tensor, torch.Tensor]:
    r0_c, r1_c = (r_act_k, r_call) if actor == 0 else (r_call, r_act_k)
    vo1_c = _street_valid_opp(r1_c, live_cards)
    vo0_c = _street_valid_opp(r0_c, live_cards)
    m0 = torch.zeros((ctx.shape[0], TURN_CLUSTERS), dtype=ctx.dtype, device=ctx.device)
    m1, cw0, cw1 = torch.zeros_like(m0), torch.zeros_like(m0), torch.zeros_like(m0)
    m0.scatter_add_(1, cl_k, r0_c / r0_c.sum(dim=1, keepdim=True).clamp_min(1e-12))
    m1.scatter_add_(1, cl_k, r1_c / r1_c.sum(dim=1, keepdim=True).clamp_min(1e-12))
    cw0.scatter_add_(1, cl_k, r0_c * vo1_c)
    cw1.scatter_add_(1, cl_k, r1_c * vo0_c)
    use_cw = cw0.sum(dim=1, keepdim=True) > 1e-12
    v0, v1 = leaf_net(ctx, m0, m1, torch.where(use_cw, cw0, m0), torch.where(use_cw, cw1, m1))
    return (v0, v1) if actor == 0 else (v1, v0)


def eval_continuous_bet_objective(
    bet_fracs: torch.Tensor,
    board_feats: torch.Tensor,
    clusters: torch.Tensor,
    spr: float,
    r0: torch.Tensor,
    r1: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
    *,
    live_cards: int,
    actor: int = 0,
    base_cfv_act: torch.Tensor | None = None,
    temp: float = 0.05,
    br_steps: int = 2,
) -> torch.Tensor:
    """Differentiable per-candidate bet objective (pot units) through leaf_net + smooth defense."""
    k = int(bet_fracs.shape[0])
    r_act, r_opp = (r0, r1) if actor == 0 else (r1, r0)
    vo_opp = _street_valid_opp(r_opp, live_cards)
    vo_act = _street_valid_opp(r_act, live_cards)
    vm = (r_act * vo_opp).sum().clamp_min(1e-12)

    next_pot = 1.0 + 2.0 * bet_fracs
    leaf_spr = (float(spr) - bet_fracs).clamp_min(0.0) / next_pot
    spr_f = torch.stack(
        [
            torch.log1p(leaf_spr) / 3.5,
            leaf_spr / (1.0 + leaf_spr),
            1.0 / (1.0 + leaf_spr),
            leaf_spr.clamp_max(20.0) / 20.0,
        ],
        dim=-1,
    )
    ctx = torch.cat([board_feats[None].expand(k, -1), spr_f], dim=1)
    cl_k = clusters[None].expand(k, -1)
    r_act_k = r_act[None].expand(k, -1)
    p_call = (1.0 / (1.0 + bet_fracs))[:, None].expand(k, r_opp.shape[0])

    for _ in range(br_steps):
        _, v_opp = _eval_leaf_values(
            ctx, cl_k, r_act_k, r_opp[None] * p_call, leaf_net, live_cards, actor
        )
        ev_call_opp = next_pot[:, None] * v_opp.gather(1, cl_k) * vo_act[None]
        p_call = torch.sigmoid((ev_call_opp + 0.5 * vo_act[None]) / temp)

    v_act, _ = _eval_leaf_values(
        ctx, cl_k, r_act_k, r_opp[None] * p_call, leaf_net, live_cards, actor
    )
    vo_fold = _street_valid_opp(r_opp[None] * (1.0 - p_call), live_cards)
    vo_call = _street_valid_opp(r_opp[None] * p_call, live_cards)
    cfv_bet = 0.5 * vo_fold + next_pot[:, None] * v_act.gather(1, cl_k) * vo_call
    if base_cfv_act is None:
        return (r_act[None] * cfv_bet).sum(dim=1) / vm
    return (r_act[None] * F.softplus(cfv_bet - base_cfv_act[None], beta=25.0)).sum(dim=1) / vm


def optimize_continuous_bet_size(
    board_feats: torch.Tensor,
    clusters: torch.Tensor,
    spr: float,
    r0: torch.Tensor,
    r1: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
    *,
    live_cards: int,
    actor: int = 0,
    base_cfv_act: torch.Tensor | None = None,
    min_frac: float = 0.15,
    max_frac: float = 2.5,
    restarts: tuple[float, ...] = (0.25, 0.55, 1.0, 1.65),
    steps: int = 20,
    lr: float = 0.15,
) -> ContinuousBetResult:
    """Optimize continuous bet fraction b* in [min_frac, min(max_frac, 0.84*spr)] via autograd."""
    if spr <= 0.0 or steps < 1 or min_frac <= 0.0 or max_frac < min_frac or not restarts:
        raise ValueError(f"Invalid continuous bet optimization args: spr={spr}, steps={steps}")
    hi = min(max_frac, (NEAR_ALL_IN_FRAC - 0.01) * float(spr))
    if hi <= min_frac + 1e-4:
        b = 0.5 * hi
        return ContinuousBetResult(b, 0.0, (b,), (0.0,))

    dev = r0.device
    net = leaf_net.to(dev).eval()
    prev_req = [p.requires_grad for p in net.parameters()]
    for p in net.parameters():
        p.requires_grad_(False)
    try:
        bf = board_feats.to(dev, dtype=torch.float32)
        cl = clusters.to(dev, dtype=torch.long)
        r0_n = r0.to(dev, dtype=torch.float32)
        r1_n = r1.to(dev, dtype=torch.float32)
        r0_n, r1_n = r0_n / r0_n.sum().clamp_min(1e-30), r1_n / r1_n.sum().clamp_min(1e-30)
        base_t = None if base_cfv_act is None else base_cfv_act.to(dev, dtype=torch.float32)

        init_u = torch.tensor(
            [min(max((f - min_frac) / (hi - min_frac), 0.03), 0.97) for f in restarts],
            dtype=torch.float32,
            device=dev,
        )
        theta = torch.logit(init_u).clone().detach().requires_grad_(True)
        opt = torch.optim.Adam([theta], lr=lr)
        for _ in range(steps):
            opt.zero_grad()
            fracs = min_frac + (hi - min_frac) * torch.sigmoid(theta)
            scores = eval_continuous_bet_objective(
                fracs,
                bf,
                cl,
                spr,
                r0_n,
                r1_n,
                net,
                live_cards=live_cards,
                actor=actor,
                base_cfv_act=base_t,
            )
            (-scores.sum()).backward()
            opt.step()

        with torch.no_grad():
            final_fracs = min_frac + (hi - min_frac) * torch.sigmoid(theta)
            final_scores = eval_continuous_bet_objective(
                final_fracs,
                bf,
                cl,
                spr,
                r0_n,
                r1_n,
                net,
                live_cards=live_cards,
                actor=actor,
                base_cfv_act=base_t,
            )
        best_idx = int(torch.argmax(final_scores).item())
        return ContinuousBetResult(
            float(final_fracs[best_idx].item()),
            float(final_scores[best_idx].item()),
            tuple(float(x) for x in final_fracs.detach().cpu().tolist()),
            tuple(float(x) for x in final_scores.detach().cpu().tolist()),
        )
    finally:
        for p, req in zip(net.parameters(), prev_req, strict=True):
            p.requires_grad_(req)


def solve_with_continuous_sizing(
    board: np.ndarray,
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
    *,
    base_bet_fractions: tuple[float, ...] = (0.5,),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 2,
    iters: int = 64,
    opt_steps: int = 20,
    device: torch.device | None = None,
) -> ContinuousSizingSolveResult:
    """Solve a Flop (3-card) or Turn (4-card) PBS and inject autograd-optimized bet size b*."""
    arr = np.asarray(board, dtype=np.int32).reshape(-1)
    if arr.shape[0] == 3:
        bf_np, cl_np = extract_flop_board_features(arr)
        live_cards = FLOP_LIVE_CARDS
    elif arr.shape[0] == 4:
        bf_np, cl_np = extract_turn_board_features(arr)
        live_cards = TURN_LIVE_CARDS
    else:
        raise ValueError(f"Expected 3-card flop or 4-card turn board, got shape {arr.shape}")

    dev = device if device is not None else reach_p0.device
    bf_t = torch.from_numpy(bf_np)[None].to(dev, dtype=torch.float32)
    cl_t = torch.from_numpy(cl_np)[None].to(dev, dtype=torch.long)
    spr_t = torch.tensor([float(spr)], dtype=torch.float32, device=dev)
    r0_t = reach_p0.to(dev, dtype=torch.float32)
    r1_t = reach_p1.to(dev, dtype=torch.float32)
    r0_n, r1_n = r0_t / r0_t.sum().clamp_min(1e-30), r1_t / r1_t.sum().clamp_min(1e-30)

    base_res = solve_street_pbs(
        bf_t,
        cl_t,
        spr_t,
        r0_n[None],
        r1_n[None],
        leaf_net,
        live_cards=live_cards,
        iters=iters,
        bet_fractions=base_bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=max_raises,
        device=dev,
    )
    opt_res = optimize_continuous_bet_size(
        bf_t[0],
        cl_t[0],
        spr,
        r0_n,
        r1_n,
        leaf_net,
        live_cards=live_cards,
        actor=0,
        base_cfv_act=base_res.cfv_p0[0],
        steps=opt_steps,
    )
    expanded_fracs = tuple(sorted((*base_bet_fractions, opt_res.best_frac)))
    exp_res = solve_street_pbs(
        bf_t,
        cl_t,
        spr_t,
        r0_n[None],
        r1_n[None],
        leaf_net,
        live_cards=live_cards,
        iters=iters,
        bet_fractions=expanded_fracs,
        raise_fractions=raise_fractions,
        max_raises=max_raises,
        device=dev,
    )
    base_ev0 = float((r0_n * base_res.cfv_p0[0]).sum() / base_res.valid_mass[0].clamp_min(1e-30))
    exp_ev0 = float((r0_n * exp_res.cfv_p0[0]).sum() / exp_res.valid_mass[0].clamp_min(1e-30))
    return ContinuousSizingSolveResult(
        base_res, exp_res, opt_res.best_frac, base_ev0, exp_ev0, exp_ev0 - base_ev0
    )
