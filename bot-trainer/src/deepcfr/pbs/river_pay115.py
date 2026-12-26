"""Fast GPU K-bucket pay115 river continuation solver and turn+river solver."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch
import torch.nn.functional as F

from deepcfr.games.cards import evaluate_7cards_batch

from .river_terminals import RIVER_COMBOS, RIVER_LIVE_CARDS
from .river_tree import RiverTree, build_river_tree
from .street_play import (
    EndValues,
    average_strategies,
    end_stakes,
    eval_strategy,
    learn_street,
    legal_actions,
    start_learning,
)
from .turn_features import (
    NUM_CARDS,
    TURN_COMBOS,
    TURN_LIVE_CARDS,
    TURN_TO_RIVER_IDX,
    turn_valid_opp_mass,
)
from .turn_oracle import RIVER_CHANCE_DENOM
from .turn_runouts import JointSolution, all_in_equity, pots_and_sprs, split_leaves
from .turn_solver import street_ends

_FLT_MIN = float(np.finfo(np.float32).tiny)
_DCFR_BETA = 0.25
_RIVER_PAIR_I, _RIVER_PAIR_J = np.triu_indices(RIVER_LIVE_CARDS, k=1)


@dataclass(frozen=True, slots=True)
class LightRiverIndex:
    """Sorted 7-card river hand rankings and card indices for a batch of final boards."""

    sorted_to_orig: torch.Tensor
    lc0: torch.Tensor
    lc1: torch.Tensor
    win_end: torch.Tensor
    lose_start: torch.Tensor


@dataclass(frozen=True, slots=True)
class RiverBatch:
    """One stratified subset of rivers across played lines for batched pay115 evaluation."""

    slots: torch.Tensor
    win_end: torch.Tensor
    lose_start: torch.Tensor
    lc0: torch.Tensor
    lc1: torch.Tensor
    cells: torch.Tensor
    scale: float


def build_light_river_index(boards5: np.ndarray, dev: torch.device) -> LightRiverIndex:
    """Build a compact sorted river index for 5-card boards [B, 5] on `dev`."""
    bsz = len(boards5)
    mask = np.ones((bsz, NUM_CARDS), dtype=bool)
    mask[np.arange(bsz)[:, None], boards5] = False
    live = np.broadcast_to(np.arange(NUM_CARDS, dtype=np.int32), (bsz, NUM_CARDS))[mask].reshape(
        bsz, RIVER_LIVE_CARDS
    )
    cards7 = np.empty((bsz, RIVER_COMBOS, 7), dtype=np.int32)
    cards7[:, :, 0], cards7[:, :, 1], cards7[:, :, 2:] = (
        live[:, _RIVER_PAIR_I],
        live[:, _RIVER_PAIR_J],
        boards5[:, None, :],
    )
    ranks = torch.from_numpy(evaluate_7cards_batch(cards7.reshape(-1, 7))).to(dev).view(bsz, -1)
    sranks, order = torch.sort(ranks, dim=1, stable=True)
    sranks_c = sranks.contiguous()
    pi = torch.as_tensor(_RIVER_PAIR_I, dtype=torch.long, device=dev)
    pj = torch.as_tensor(_RIVER_PAIR_J, dtype=torch.long, device=dev)
    return LightRiverIndex(
        order,
        pi[order],
        pj[order],
        torch.searchsorted(sranks_c, sranks_c, right=False),
        torch.searchsorted(sranks_c, sranks_c, right=True),
    )


def _valid_mass(lc0: torch.Tensor, lc1: torch.Tensor, opp_v: torch.Tensor) -> torch.Tensor:
    n_l, n_b, n_c = opp_v.shape
    csum = torch.zeros((n_l, n_b, RIVER_LIVE_CARDS), dtype=opp_v.dtype, device=opp_v.device)
    c0, c1 = lc0[None].expand(n_l, n_b, n_c), lc1[None].expand(n_l, n_b, n_c)
    csum.scatter_add_(2, c0, opp_v)
    csum.scatter_add_(2, c1, opp_v)
    return opp_v.sum(dim=2, keepdim=True) - csum.gather(2, c0) - csum.gather(2, c1) + opp_v


class RiverPay115:
    """GPU-batched K-bucket river betting-premium solver with alternating DCFR+ steps."""

    def __init__(self, tree: RiverTree, n_batch: int, k_buckets: int, dev: torch.device) -> None:
        self.tree, self.k_buckets, self.dev = tree, k_buckets, dev
        self.dec_ids = list(tree.decision_ids)
        self.legal = {n: legal_actions(tree.nodes[n]) for n in self.dec_ids}
        self.legal_cnt = {
            n: m.float().sum(1, keepdim=True).unsqueeze(-1) for n, m in self.legal.items()
        }
        self.regrets = {
            n: torch.zeros((n_batch, m.shape[1], k_buckets), device=dev)
            for n, m in self.legal.items()
        }
        self.strat_sum = {n: torch.zeros_like(r) for n, r in self.regrets.items()}
        self.stakes = {
            n: end_stakes(tree.nodes[n]).unsqueeze(-1) for n in (*tree.fold_ids, *tree.showdown_ids)
        }
        self.ticks = torch.zeros((n_batch, 2), dtype=torch.int64, device=dev)
        self.centers = (torch.arange(k_buckets, device=dev, dtype=torch.float32) + 0.5) / k_buckets

    def _cutoffs(
        self,
        me_v: torch.Tensor,
        me_b: torch.Tensor,
        me_h: torch.Tensor,
        raw_cut: torch.Tensor,
        opp_h: torch.Tensor,
        opp_m: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        cnum = torch.zeros_like(me_h).scatter_add_(1, me_b, me_v * raw_cut)
        valid = (me_h > 1e-20).float()
        cut = torch.where(valid > 0, cnum / me_h.clamp_min(1e-30), self.centers[None] * opp_m)
        cdf = opp_h.cumsum(dim=1)
        idx = torch.searchsorted(cdf.contiguous(), cut.contiguous(), right=True).clamp_(
            0, self.k_buckets - 1
        )
        lower, pj = F.pad(cdf[:, :-1], (1, 0)).gather(1, idx), opp_h.gather(1, idx)
        frac = torch.where(
            pj > 0, ((cut - lower) / pj.clamp_min(1e-30)).clamp_(0.0, 1.0), torch.zeros_like(cut)
        )
        return cut, valid, idx, frac

    def _forward(
        self,
        slot_idx: torch.Tensor,
        p_seat: int,
        opp_pdf: torch.Tensor,
        idx_k: torch.Tensor,
        frac_k: torch.Tensor,
        *,
        use_avg: bool,
    ) -> tuple[list[torch.Tensor], dict[int, torch.Tensor]]:
        nodes, table = self.tree.nodes, self.strat_sum if use_avg else self.regrets
        x_opp, u_vals, strats = [opp_pdf] * len(nodes), [opp_pdf] * len(nodes), {}
        for nid, nd in enumerate(nodes):
            xi = x_opp[nid]
            if nd.kind == "decision":
                leg = self.legal[nid][slot_idx].unsqueeze(-1)
                pos = table[nid][slot_idx].clamp_min(0.0) * leg
                denom = pos.sum(dim=1, keepdim=True)
                strat = torch.where(
                    denom > _FLT_MIN,
                    pos / denom.clamp_min(_FLT_MIN),
                    leg.float() / self.legal_cnt[nid][slot_idx],
                )
                strats[nid] = strat
                for a, cid in enumerate(nd.children):
                    x_opp[cid] = xi if nd.actor == p_seat else xi * strat[:, a, :]
            elif nd.kind == "showdown":
                pre, st = F.pad(xi.cumsum(dim=1), (1, 0)), self.stakes[nid][slot_idx]
                u_vals[nid] = (2.0 * st) * (
                    pre.gather(1, idx_k) + frac_k * xi.gather(1, idx_k)
                ) - st * pre[:, -1:]
            else:
                sign = 1.0 if nd.actor == p_seat else -1.0
                u_vals[nid] = (
                    sign * self.stakes[nid][slot_idx] * xi.sum(dim=1, keepdim=True)
                ).expand_as(xi)
        return u_vals, strats

    def _traverse(
        self,
        slots: torch.Tensor,
        p_seat: int,
        inputs: tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor],
        *,
        update: bool,
        best_response: bool = False,
    ) -> torch.Tensor:
        opp_pdf, valid, idx_k, frac_k = inputs
        u_vals, strats = self._forward(slots, p_seat, opp_pdf, idx_k, frac_k, use_avg=not update)
        dp = dn = tk = torch.zeros(1, device=self.dev)
        if update:
            self.ticks[slots, p_seat] += 1
            tk = self.ticks[slots, p_seat].float()[:, None, None]
            t15, tb = tk.pow(1.5), tk.pow(_DCFR_BETA)
            dp, dn = t15 / (t15 + 1.0), tb / (tb + 1.0)
        for nid in reversed(self.dec_ids):
            nd = self.tree.nodes[nid]
            gains = torch.stack([u_vals[cid] for cid in nd.children], dim=1)
            if nd.actor != p_seat:
                u_vals[nid] = gains.sum(dim=1)
                continue
            leg = self.legal[nid][slots].unsqueeze(-1)
            if best_response:
                u_vals[nid] = gains.masked_fill(~leg, float("-inf")).max(dim=1).values
                continue
            vn = (strats[nid] * gains).sum(dim=1)
            u_vals[nid] = vn
            if update:
                reg = self.regrets[nid][slots]
                self.regrets[nid][slots] = (
                    reg * torch.where(reg > 0, dp, dn)
                    + (gains - vn[:, None, :]) * valid[:, None, :] * leg
                )
                self.strat_sum[nid][slots] += strats[nid] * (tk * valid[:, None, :])
        return u_vals[0]

    def eval_premiums(
        self,
        batch: RiverBatch,
        v0: torch.Tensor,
        v1: torch.Tensor,
        player: int,
        n_lines: int,
        *,
        inner_iters: int,
        update: bool,
        best_response: bool = False,
    ) -> torch.Tensor:
        """Compute card-removal-weighted river betting premiums over exact checkdowns."""
        bsz, k_b = v0.shape[0], self.k_buckets
        we, ls = batch.win_end.repeat(n_lines, 1), batch.lose_start.repeat(n_lines, 1)
        p0, p1 = F.pad(v0.cumsum(dim=1), (1, 0)), F.pad(v1.cumsum(dim=1), (1, 0))
        m0, m1 = p0[:, -1:], p1[:, -1:]
        rc0 = 0.5 * (p1.gather(1, we) + p1.gather(1, ls))
        rc1 = 0.5 * (p0.gather(1, we) + p0.gather(1, ls))
        b0 = (
            (torch.where(m1 > 1e-20, rc0 / m1.clamp_min(1e-20), rc1 / m0.clamp_min(1e-20)) * k_b)
            .long()
            .clamp_(0, k_b - 1)
        )
        b1 = (
            (torch.where(m0 > 1e-20, rc1 / m0.clamp_min(1e-20), rc0 / m1.clamp_min(1e-20)) * k_b)
            .long()
            .clamp_(0, k_b - 1)
        )
        h0 = torch.zeros((bsz, k_b), device=self.dev).scatter_add_(1, b0, v0)
        h1 = torch.zeros((bsz, k_b), device=self.dev).scatter_add_(1, b1, v1)
        c0, val0, idx0, fr0 = self._cutoffs(v0, b0, h0, rc0, h1, m1)
        c1, val1, idx1, fr1 = self._cutoffs(v1, b1, h1, rc1, h0, m0)
        cuts, pair = (c0, c1), ((h1, val0, idx0, fr0), (h0, val1, idx1, fr1))
        opp = 1 - player

        if update:
            u_sum, w_sum = torch.zeros_like(cuts[player]), 0.0
            for m in range(1, inner_iters + 1):
                self._traverse(batch.slots, opp, pair[opp], update=True)
                u_sum.add_(
                    self._traverse(batch.slots, player, pair[player], update=True), alpha=float(m)
                )
                w_sum += m
            u_me = u_sum / w_sum
        else:
            u_me = self._traverse(
                batch.slots, player, pair[player], update=False, best_response=best_response
            )

        opp_m = m1 if player == 0 else m0
        prem_k = torch.where(
            opp_m > 1e-18,
            (u_me - (cuts[player] - 0.5 * opp_m)) / opp_m.clamp_min(1e-18),
            torch.zeros_like(u_me),
        )
        opp_v = (v1 if player == 0 else v0).reshape(n_lines, batch.win_end.shape[0], RIVER_COMBOS)
        return prem_k.gather(1, b0 if player == 0 else b1) * _valid_mass(
            batch.lc0, batch.lc1, opp_v
        ).reshape(-1, RIVER_COMBOS)


def _turn_batches(
    r_idx: LightRiverIndex,
    sorted_turn_of_r: torch.Tensor,
    n_played: int,
    kr: int,
    dev: torch.device,
) -> list[RiverBatch]:
    n_batches = TURN_LIVE_CARDS // kr
    line_base = torch.arange(n_played, device=dev) * TURN_LIVE_CARDS
    scale = (float(TURN_LIVE_CARDS) / float(kr)) / float(RIVER_CHANCE_DENOM)
    batches: list[RiverBatch] = []
    for b in range(n_batches):
        r_ids = torch.arange(b, TURN_LIVE_CARDS, n_batches, dtype=torch.long, device=dev)
        slots = (line_base[:, None] + r_ids[None, :]).reshape(-1)
        cells = sorted_turn_of_r[r_ids].reshape(-1)
        batches.append(
            RiverBatch(
                slots,
                r_idx.win_end[r_ids],
                r_idx.lose_start[r_ids],
                r_idx.lc0[r_ids],
                r_idx.lc1[r_ids],
                cells,
                scale,
            )
        )
    return batches


@torch.no_grad()
def solve_turn_pay115(
    board4: np.ndarray,
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    *,
    iters: int = 160,
    kr: int = 8,
    k_buckets: int = 32,
    inner_river_iters: int = 3,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
) -> JointSolution:
    """Solve one HU turn with exact 48-river checkdowns and K-bucket pay115 river premiums."""
    if board4.shape != (4,) or reach_p0.shape != (TURN_COMBOS,) or reach_p1.shape != (TURN_COMBOS,):
        raise ValueError(f"Expected a 4-card board and ranges of length {TURN_COMBOS}")
    if kr < 1 or TURN_LIVE_CARDS % kr != 0:
        raise ValueError(f"kr must divide {TURN_LIVE_CARDS}, got {kr}")
    root0, root1 = ((r / r.sum()).float()[None] for r in (reach_p0, reach_p1))
    dealt_mass = float((root0 * turn_valid_opp_mass(root1)).sum())
    if not dealt_mass > 0.0:
        raise ValueError("The ranges need two hands that can be dealt together")
    dev = root0.device
    rivers = np.setdiff1d(np.arange(NUM_CARDS, dtype=np.int32), board4)
    boards5 = np.column_stack([np.tile(board4, (TURN_LIVE_CARDS, 1)), rivers])
    r_idx = build_light_river_index(boards5, dev)
    sorted_turn_of_r = torch.as_tensor(TURN_TO_RIVER_IDX, device=dev).gather(
        1, r_idx.sorted_to_orig
    )
    turn_eq = all_in_equity(r_idx.win_end, sorted_turn_of_r)

    spr_t = torch.tensor([spr], device=dev)
    t_tree = build_river_tree(
        spr_t, bet_fractions=bet_fractions, raise_fractions=raise_fractions, max_raises=2
    )
    t_pots, r_sprs = pots_and_sprs(t_tree, spr_t)
    allin_m, played_m = split_leaves(t_tree, r_sprs)
    allin_l, played_l = allin_m[:, 0].nonzero()[:, 0], played_m[:, 0].nonzero()[:, 0]
    if len(played_l) == 0:
        raise ValueError(f"The players have no chips left to bet: SPR {spr}")
    r_tree = build_river_tree(
        r_sprs[played_l, 0].repeat_interleave(TURN_LIVE_CARDS),
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=2,
    )
    pay115 = RiverPay115(r_tree, len(played_l) * TURN_LIVE_CARDS, k_buckets, dev)
    batches = _turn_batches(r_idx, sorted_turn_of_r, len(played_l), kr, dev)
    learned = start_learning(t_tree, TURN_COMBOS)

    def make_ends(batch: RiverBatch, *, update: bool, best_response: bool = False) -> EndValues:
        def leaf_values(r0: torch.Tensor, r1: torch.Tensor, player: int) -> torch.Tensor:
            out = torch.zeros_like(r0)
            opp = r1 if player == 0 else r0
            out[allin_l, 0] = 0.5 * t_pots[allin_l] * (opp[allin_l, 0] @ turn_eq.T)
            cd_exact = 0.5 * (opp[played_l, 0] @ turn_eq.T)
            r_prems = pay115.eval_premiums(
                batch,
                r0[played_l, 0][:, batch.cells].reshape(-1, RIVER_COMBOS),
                r1[played_l, 0][:, batch.cells].reshape(-1, RIVER_COMBOS),
                player,
                len(played_l),
                inner_iters=inner_river_iters,
                update=update,
                best_response=best_response,
            ).reshape(len(played_l), -1)
            t_prem = torch.zeros((len(played_l), TURN_COMBOS), device=dev)
            t_prem.index_add_(1, batch.cells, r_prems)
            out[played_l, 0] = t_pots[played_l] * (cd_exact + t_prem * batch.scale)
            return out

        return street_ends(t_tree, leaf_values)

    for t in range(1, iters + 1):
        ends = make_ends(batches[(t - 1) % len(batches)], update=True)
        for player in (0, 1):
            learn_street(t_tree, ends, learned, (root0, root1), player, t)

    strategies = average_strategies(t_tree, learned)
    full_batch = _turn_batches(r_idx, sorted_turn_of_r, len(played_l), TURN_LIVE_CARDS, dev)[0]

    def win(p: int, *, br: bool = False) -> float:
        ends = make_ends(full_batch, update=False, best_response=br)
        cfvs = eval_strategy(t_tree, ends, strategies, (root0, root1), p, best_response=br)
        return float(((root0, root1)[p] * cfvs).sum()) / dealt_mass

    return JointSolution(t_tree, strategies, win(0), 0.5 * (win(0, br=True) + win(1, br=True)))
