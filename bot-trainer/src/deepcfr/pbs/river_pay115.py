"""Fast GPU K-bucket pay115 river continuation solver and turn+river solver."""

from __future__ import annotations

from dataclasses import dataclass
from functools import partial

import numpy as np
import torch
import torch.nn.functional as F

from deepcfr.games.cards import evaluate_7cards_batch

from .river_terminals import RIVER_COMBOS, RIVER_LIVE_CARDS
from .river_tree import RiverNode, RiverTree, build_river_tree
from .street_play import (
    EndValues,
    Tables,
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


# Opponent mass by bucket, which of the player's buckets hold hands, and where each one's equity
# falls among the opponent's buckets: the bucket and the fraction of it that the hand beats.
_BucketHands = tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]


@dataclass(frozen=True, slots=True)
class _RiverGames:
    """The betting of some rivers, and what the players learned there, by position in the tree."""

    nodes: tuple[RiverNode, ...]
    legal: dict[int, torch.Tensor]  # decision node -> [games, A, 1]
    stakes: dict[int, torch.Tensor]  # terminal node -> [games, 1]
    regrets: Tables
    sums: Tables


def _play_forward(
    games: _RiverGames, weights: Tables, player: int, hands: _BucketHands
) -> tuple[Tables, Tables]:
    """The player's values where the river ends, and the play that some weights stand for."""
    opp, _, bucket, beaten = hands
    reaches, values, play = [opp] * len(games.nodes), {}, {}
    for nid, node in enumerate(games.nodes):
        reach = reaches[nid]
        if node.kind == "decision":
            legal = games.legal[nid]
            positive = weights[nid].clamp_min(0.0) * legal
            total = positive.sum(dim=1, keepdim=True)
            even = legal / legal.sum(dim=1, keepdim=True)
            play[nid] = torch.where(total > _FLT_MIN, positive / total.clamp_min(_FLT_MIN), even)
            for a, child in enumerate(node.children):
                reaches[child] = reach if node.actor == player else reach * play[nid][:, a]
            continue
        stakes, mass = games.stakes[nid], reach.sum(dim=1, keepdim=True)
        if node.kind == "fold":
            sign = 1.0 if node.actor == player else -1.0
            values[nid] = (sign * stakes * mass).expand_as(reach)
            continue
        below, same = F.pad(reach.cumsum(dim=1), (1, 0)).gather(1, bucket), reach.gather(1, bucket)
        values[nid] = stakes * (2.0 * (below + beaten * same) - mass)
    return values, play


def _learn_once(
    games: _RiverGames, player: int, hands: _BucketHands, iteration: torch.Tensor
) -> torch.Tensor:
    """Improve one player's play in every game; return the value of their buckets before that."""
    values, play = _play_forward(games, games.regrets, player, hands)
    keep_good, keep_bad = ((t := iteration**power) / (t + 1.0) for power in (1.5, _DCFR_BETA))
    held = hands[1][:, None]
    for nid in reversed(play):
        node = games.nodes[nid]
        gains = torch.stack([values[child] for child in node.children], dim=1)
        if node.actor != player:
            values[nid] = gains.sum(dim=1)
            continue
        values[nid] = (play[nid] * gains).sum(dim=1)
        regrets = games.regrets[nid]
        kept = regrets * torch.where(regrets > 0, keep_good, keep_bad)
        gained = (gains - values[nid][:, None]) * held * games.legal[nid]
        games.regrets[nid] = kept + gained
        games.sums[nid] = games.sums[nid] + play[nid] * (iteration * held)
    return values[0]


def _value_average_play(
    games: _RiverGames, player: int, hands: _BucketHands, *, best_response: bool
) -> torch.Tensor:
    """The value of a player's buckets against the average play, following it or exploiting it."""
    values, play = _play_forward(games, games.sums, player, hands)
    for nid in reversed(play):
        node = games.nodes[nid]
        gains = torch.stack([values[child] for child in node.children], dim=1)
        if node.actor != player:
            values[nid] = gains.sum(dim=1)
        elif best_response:
            illegal = games.legal[nid] == 0.0
            values[nid] = gains.masked_fill(illegal, float("-inf")).amax(dim=1)
        else:
            values[nid] = (play[nid] * gains).sum(dim=1)
    return values[0]


class RiverPay115:
    """GPU-batched K-bucket river betting-premium solver with alternating DCFR+ steps."""

    def __init__(self, tree: RiverTree, n_batch: int, k_buckets: int, dev: torch.device) -> None:
        self.k_buckets, self.dev = k_buckets, dev
        ends = (*tree.fold_ids, *tree.showdown_ids)

        def tables() -> Tables:
            shapes = {n: legal_actions(tree.nodes[n]).shape for n in tree.decision_ids}
            return {n: torch.zeros((*shape, k_buckets), device=dev) for n, shape in shapes.items()}

        self.games = _RiverGames(
            tree.nodes,
            {n: legal_actions(tree.nodes[n]).float()[:, :, None] for n in tree.decision_ids},
            {n: end_stakes(tree.nodes[n])[:, None] for n in ends},
            tables(),
            tables(),
        )
        self.visits = torch.zeros(n_batch, device=dev)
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

    def _load(self, slots: torch.Tensor) -> _RiverGames:
        """Copy the games of some rivers, which is faster than indexing them on every step."""
        games = self.games
        columns = (games.legal, games.stakes, games.regrets, games.sums)
        return _RiverGames(games.nodes, *({n: t[slots] for n, t in c.items()} for c in columns))

    def _learn(
        self,
        slots: torch.Tensor,
        player: int,
        hands: tuple[_BucketHands, _BucketHands],
        inner_iters: int,
    ) -> torch.Tensor:
        """Improve both players' play; return the player's average value, later steps weighing more."""
        games, total = self._load(slots), torch.zeros_like(hands[player][0])
        for step in range(1, inner_iters + 1):
            iteration = self.visits[slots][:, None, None] + step
            _learn_once(games, 1 - player, hands[1 - player], iteration)
            total += step * _learn_once(games, player, hands[player], iteration)
        for nid in games.regrets:
            self.games.regrets[nid][slots] = games.regrets[nid]
            self.games.sums[nid][slots] = games.sums[nid]
        self.visits[slots] += inner_iters
        return total / (0.5 * inner_iters * (inner_iters + 1))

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

        if update:
            u_me = self._learn(batch.slots, player, pair, inner_iters)
        else:
            games = self._load(batch.slots)
            u_me = _value_average_play(games, player, pair[player], best_response=best_response)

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
) -> list[RiverBatch]:
    n_batches, dev = TURN_LIVE_CARDS // kr, sorted_turn_of_r.device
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
    rivers_played = partial(_turn_batches, r_idx, sorted_turn_of_r, len(played_l))
    batches = rivers_played(kr)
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
    full_batch = rivers_played(TURN_LIVE_CARDS)[0]

    def win(p: int, *, br: bool = False) -> float:
        ends = make_ends(full_batch, update=False, best_response=br)
        cfvs = eval_strategy(t_tree, ends, strategies, (root0, root1), p, best_response=br)
        return float(((root0, root1)[p] * cfvs).sum()) / dealt_mass

    return JointSolution(t_tree, strategies, win(0), 0.5 * (win(0, br=True) + win(1, br=True)))
