"""Fast GPU HU flop+turn+river solver using exact 48-river checkdowns and K-bucket pay115 rivers."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import numpy as np
import torch

from .flop_features import FLOP_COMBOS, FLOP_LIVE_CARDS, FLOP_TO_TURN_IDX, flop_valid_opp_mass
from .flop_oracle import TURN_CHANCE_DENOM
from .river_pay115 import LightRiverIndex, RiverBatch, RiverPay115, build_light_river_index
from .river_terminals import RIVER_COMBOS
from .river_tree import RiverTree, build_river_tree
from .street_play import (
    EndValues,
    Reaches,
    average_strategies,
    eval_strategy,
    learn_street,
    start_learning,
)
from .turn_features import NUM_CARDS, TURN_COMBOS, TURN_LIVE_CARDS, TURN_TO_RIVER_IDX
from .turn_oracle import RIVER_CHANCE_DENOM
from .turn_runouts import JointSolution, all_in_equity, pots_and_sprs, split_leaves
from .turn_solver import street_ends

_PlayTurns = Callable[[Reaches, int], torch.Tensor]


@dataclass(frozen=True, slots=True)
class _DealtFlop:
    f_tree: RiverTree
    f_pots: torch.Tensor
    f_sprs: torch.Tensor
    flop_all_in: torch.Tensor
    flop_played: torch.Tensor
    turn_combos: torch.Tensor
    flop_equity: torch.Tensor
    turn_equity: torch.Tensor
    r_idx: LightRiverIndex
    sorted_turn_of_r: torch.Tensor


def _make_river_batches(
    r_idx: LightRiverIndex,
    sorted_turn_of_r: torch.Tensor,
    n_t_played: int,
    kr: int,
    dev: torch.device,
) -> list[RiverBatch]:
    n_batches = TURN_LIVE_CARDS // kr
    t_all = torch.arange(FLOP_LIVE_CARDS, device=dev)
    line_base = torch.arange(n_t_played, device=dev) * (FLOP_LIVE_CARDS * TURN_LIVE_CARDS)
    t_local = torch.arange(FLOP_LIVE_CARDS, device=dev).repeat_interleave(kr)
    scale = (float(TURN_LIVE_CARDS) / float(kr)) / float(RIVER_CHANCE_DENOM)
    batches: list[RiverBatch] = []
    for b in range(n_batches):
        r_ids = torch.arange(b, TURN_LIVE_CARDS, n_batches, dtype=torch.long, device=dev)
        rb = (t_all[:, None] * TURN_LIVE_CARDS + r_ids[None, :]).reshape(-1)
        slots = (line_base[:, None] + rb[None, :]).reshape(-1)
        cells = (
            t_local[:, None] * TURN_COMBOS + sorted_turn_of_r[:, r_ids, :].reshape(-1, RIVER_COMBOS)
        ).reshape(-1)
        batches.append(
            RiverBatch(
                slots,
                r_idx.win_end[rb],
                r_idx.lose_start[rb],
                r_idx.lc0[rb],
                r_idx.lc1[rb],
                cells,
                scale,
            )
        )
    return batches


def _deal_flop_fast(
    board3: np.ndarray,
    spr: float,
    bet_fractions: tuple[float, ...],
    raise_fractions: tuple[float, ...],
    dev: torch.device,
) -> _DealtFlop:
    spr_t = torch.tensor([spr], device=dev)
    f_tree = build_river_tree(
        spr_t, bet_fractions=bet_fractions, raise_fractions=raise_fractions, max_raises=2
    )
    f_pots, turn_sprs = pots_and_sprs(f_tree, spr_t)
    f_allin_m, f_played_m = split_leaves(f_tree, turn_sprs)
    flop_all_in, flop_played = f_allin_m[:, 0].nonzero()[:, 0], f_played_m[:, 0].nonzero()[:, 0]
    if len(flop_played) == 0:
        raise ValueError(f"The players have no chips left to bet: SPR {spr}")

    turn_cards = np.setdiff1d(np.arange(NUM_CARDS, dtype=np.int32), board3)
    boards5 = np.empty((FLOP_LIVE_CARDS, TURN_LIVE_CARDS, 5), dtype=np.int32)
    boards5[:, :, :3], boards5[:, :, 3] = board3[None, None, :], turn_cards[:, None]
    for t_i in range(FLOP_LIVE_CARDS):
        boards5[t_i, :, 4] = np.delete(turn_cards, t_i)
    r_idx = build_light_river_index(boards5.reshape(-1, 5), dev)

    turn_to_r = torch.as_tensor(TURN_TO_RIVER_IDX, device=dev).repeat(FLOP_LIVE_CARDS, 1)
    sorted_turn_of_r = turn_to_r.gather(1, r_idx.sorted_to_orig).view(
        FLOP_LIVE_CARDS, TURN_LIVE_CARDS, RIVER_COMBOS
    )
    ranks_v = r_idx.win_end.view(FLOP_LIVE_CARDS, TURN_LIVE_CARDS, RIVER_COMBOS)
    turn_equity = torch.stack(
        [all_in_equity(ranks_v[t], sorted_turn_of_r[t]) for t in range(FLOP_LIVE_CARDS)]
    )
    turn_combos = torch.as_tensor(FLOP_TO_TURN_IDX, device=dev)
    flop_equity = torch.zeros((FLOP_COMBOS, FLOP_COMBOS), device=dev)
    for tc_row, teq_row in zip(turn_combos, turn_equity, strict=True):
        flop_equity[tc_row[:, None], tc_row[None]] += teq_row / TURN_CHANCE_DENOM
    return _DealtFlop(
        f_tree,
        f_pots,
        turn_sprs[flop_played, 0],
        flop_all_in,
        flop_played,
        turn_combos,
        flop_equity,
        turn_equity,
        r_idx,
        sorted_turn_of_r,
    )


def _flop_ends(dealt: _DealtFlop, play_turns: _PlayTurns) -> EndValues:
    n_played_f = len(dealt.flop_played)

    def leaf_values(r0: torch.Tensor, r1: torch.Tensor, player: int) -> torch.Tensor:
        out = torch.zeros_like(r0)
        opp_all = (r1 if player == 0 else r0)[dealt.flop_all_in, 0]
        out[dealt.flop_all_in, 0] = (
            0.5 * dealt.f_pots[dealt.flop_all_in] * (opp_all @ dealt.flop_equity.T)
        )
        d0 = r0[dealt.flop_played, 0][:, dealt.turn_combos].reshape(-1, TURN_COMBOS)
        d1 = r1[dealt.flop_played, 0][:, dealt.turn_combos].reshape(-1, TURN_COMBOS)
        totals = torch.zeros((n_played_f, FLOP_COMBOS), device=r0.device)
        totals.index_add_(
            1, dealt.turn_combos.reshape(-1), play_turns((d0, d1), player).reshape(n_played_f, -1)
        )
        out[dealt.flop_played, 0] = dealt.f_pots[dealt.flop_played] * totals / TURN_CHANCE_DENOM
        return out

    return street_ends(dealt.f_tree, leaf_values)


def _validate_inputs(
    board3: np.ndarray, reach_p0: torch.Tensor, reach_p1: torch.Tensor, kr: int
) -> tuple[torch.Tensor, torch.Tensor, float]:
    if board3.shape != (3,) or reach_p0.shape != (FLOP_COMBOS,) or reach_p1.shape != (FLOP_COMBOS,):
        raise ValueError(f"Expected a 3-card board and ranges of length {FLOP_COMBOS}")
    if kr < 1 or TURN_LIVE_CARDS % kr != 0:
        raise ValueError(f"kr must divide {TURN_LIVE_CARDS}, got {kr}")
    r0, r1 = ((r / r.sum()).float()[None] for r in (reach_p0, reach_p1))
    dealt_mass = float((r0 * flop_valid_opp_mass(r1)).sum())
    if not dealt_mass > 0.0:
        raise ValueError("The ranges need two hands that can be dealt together")
    return r0, r1, dealt_mass


@torch.no_grad()
def solve_flop_pay115(
    board3: np.ndarray,
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    *,
    iters: int = 160,
    kr: int = 8,
    k_buckets: int = 32,
    inner_river_iters: int = 3,
    bet_fractions: tuple[float, ...] = (0.75,),
    raise_fractions: tuple[float, ...] = (),
) -> JointSolution:
    """Solve one HU flop ~10x faster using exact 48-river checkdowns + K-bucket pay115 rivers."""
    root0, root1, dealt_mass = _validate_inputs(board3, reach_p0, reach_p1, kr)
    dev = root0.device
    dealt = _deal_flop_fast(board3, spr, bet_fractions, raise_fractions, dev)
    n_played_f = len(dealt.flop_played)

    t_tree = build_river_tree(
        dealt.f_sprs.repeat_interleave(FLOP_LIVE_CARDS),
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=2,
    )
    t_pots_all, r_sprs_all = pots_and_sprs(t_tree, dealt.f_sprs.repeat_interleave(FLOP_LIVE_CARDS))
    t_allin_m, t_played_m = split_leaves(t_tree, r_sprs_all)
    t_pots_lf, r_sprs_lf = t_pots_all[:, ::FLOP_LIVE_CARDS], r_sprs_all[:, ::FLOP_LIVE_CARDS]
    allin_l, allin_f = t_allin_m[:, ::FLOP_LIVE_CARDS].nonzero(as_tuple=True)
    played_l, played_f = t_played_m[:, ::FLOP_LIVE_CARDS].nonzero(as_tuple=True)
    n_t_played = len(played_l)

    r_tree = build_river_tree(
        r_sprs_lf[played_l, played_f].repeat_interleave(FLOP_LIVE_CARDS * TURN_LIVE_CARDS),
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=2,
    )
    pay115 = RiverPay115(r_tree, n_t_played * FLOP_LIVE_CARDS * TURN_LIVE_CARDS, k_buckets, dev)
    batches = _make_river_batches(dealt.r_idx, dealt.sorted_turn_of_r, n_t_played, kr, dev)
    turn_learned, flop_learned = (
        start_learning(t_tree, TURN_COMBOS),
        start_learning(dealt.f_tree, FLOP_COMBOS),
    )

    def make_turn_ends(
        batch: RiverBatch, *, update: bool, best_response: bool = False
    ) -> EndValues:
        def leaf_values(r0: torch.Tensor, r1: torch.Tensor, player: int) -> torch.Tensor:
            by_f = [r.view(len(r), n_played_f, FLOP_LIVE_CARDS, TURN_COMBOS) for r in (r0, r1)]
            t_out = torch.zeros_like(by_f[0])
            t_out[allin_l, allin_f] = (
                0.5
                * t_pots_lf[allin_l, allin_f][:, None, None]
                * torch.einsum(
                    "tho,lto->lth", dealt.turn_equity, by_f[1 - player][allin_l, allin_f]
                )
            )
            cd_exact = 0.5 * torch.einsum(
                "tho,lto->lth", dealt.turn_equity, by_f[1 - player][played_l, played_f]
            )
            p0_f = by_f[0][played_l, played_f].reshape(n_t_played, -1)
            p1_f = by_f[1][played_l, played_f].reshape(n_t_played, -1)
            r_prems = pay115.eval_premiums(
                batch,
                p0_f[:, batch.cells].reshape(-1, RIVER_COMBOS),
                p1_f[:, batch.cells].reshape(-1, RIVER_COMBOS),
                player,
                n_t_played,
                inner_iters=inner_river_iters,
                update=update,
                best_response=best_response,
            ).reshape(n_t_played, -1)
            t_prem = torch.zeros((n_t_played, FLOP_LIVE_CARDS * TURN_COMBOS), device=dev)
            t_prem.index_add_(1, batch.cells, r_prems)
            t_out[played_l, played_f] = t_pots_lf[played_l, played_f][:, None, None] * (
                cd_exact + t_prem.view(n_t_played, FLOP_LIVE_CARDS, TURN_COMBOS) * batch.scale
            )
            return t_out.view_as(r0)

        return street_ends(t_tree, leaf_values)

    for t in range(1, iters + 1):
        t_ends = make_turn_ends(batches[(t - 1) % len(batches)], update=True)

        def play_t(dr: Reaches, fp: int, te: EndValues = t_ends, it: int = t) -> torch.Tensor:
            return learn_street(t_tree, te, turn_learned, dr, fp, it)

        f_ends = _flop_ends(dealt, play_t)
        for player in (0, 1):
            learn_street(dealt.f_tree, f_ends, flop_learned, (root0, root1), player, t)

    strategies, turn_avg = (
        average_strategies(dealt.f_tree, flop_learned),
        average_strategies(t_tree, turn_learned),
    )
    full_batch = _make_river_batches(
        dealt.r_idx, dealt.sorted_turn_of_r, n_t_played, TURN_LIVE_CARDS, dev
    )[0]

    def win(player: int, *, best_response: bool) -> float:
        eval_t_ends = make_turn_ends(full_batch, update=False, best_response=best_response)

        def eval_t(dr: Reaches, fp: int) -> torch.Tensor:
            return eval_strategy(t_tree, eval_t_ends, turn_avg, dr, fp, best_response=best_response)

        cfvs = eval_strategy(
            dealt.f_tree,
            _flop_ends(dealt, eval_t),
            strategies,
            (root0, root1),
            player,
            best_response=best_response,
        )
        return float(((root0, root1)[player] * cfvs).sum()) / dealt_mass

    exploitability = 0.5 * (win(0, best_response=True) + win(1, best_response=True))
    return JointSolution(dealt.f_tree, strategies, win(0, best_response=False), exploitability)
