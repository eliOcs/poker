"""Joint HU turn+river solver: every river keeps its own strategy instead of a network estimate."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from functools import partial

import numpy as np
import torch

from .river_solver import (
    dcfr_river_update,
    eval_river_strategy,
    propagate_reaches,
    regret_match,
    solve_river_pbs,
)
from .river_terminals import (
    RIVER_COMBOS,
    RiverBoardIndex,
    build_river_board_index,
    eval_showdown_cfv,
)
from .river_tree import RiverTree, build_river_tree
from .turn_features import (
    NUM_CARDS,
    TURN_COMBOS,
    TURN_LIVE_CARDS,
    TURN_TO_RIVER_IDX,
    turn_valid_opp_mass,
)
from .turn_oracle import RIVER_CHANCE_DENOM
from .turn_solver import best_response_gain, dcfr_street_update, eval_street_strategy

ALL_IN_SPR = 1e-5  # a smaller stack is only the rounding error of an all-in

_Tables = dict[int, torch.Tensor]  # decision node -> [B, A, combos]
_Reaches = tuple[torch.Tensor, torch.Tensor]
_PlayRivers = Callable[[_Reaches, int], torch.Tensor]  # both reaches, player -> river CFVs


@dataclass(frozen=True, slots=True)
class TurnRiverSolution:
    """Equilibrium turn strategies for one HU spot, solved together with all 48 rivers."""

    tree: RiverTree
    turn_strategies: _Tables  # node -> [1, A, 1128]
    ev_p0: float  # player 0's average win in pots, where 0 is half of the pot
    exploitability: float  # average pot fraction a perfect opponent wins across both streets


@dataclass(frozen=True, slots=True)
class _Learned:
    """DCFR+ state for every decision of a batched tree."""

    regrets: _Tables
    sums: _Tables
    current: _Tables


@dataclass(frozen=True, slots=True)
class _Rivers:
    """The 48 rivers after each of some turn leaves, as one batch."""

    leaves: torch.Tensor  # [L] positions in the turn tree's showdown_ids
    pots: torch.Tensor  # [L, 1] in turn pots
    index: RiverBoardIndex
    turn_combos: torch.Tensor  # [48, 1081] turn combo of each river combo


def _fresh(tree: RiverTree, combos: int) -> _Learned:
    legal = {n: mask for n in tree.decision_ids if (mask := tree.nodes[n].legal) is not None}
    zeros = {n: torch.zeros((*m.shape, combos), device=m.device) for n, m in legal.items()}
    current = {n: regret_match(zeros[n], m) for n, m in legal.items()}
    return _Learned(dict(zeros), dict(zeros), current)


def _average(tree: RiverTree, learned: _Learned) -> _Tables:
    nodes = {n: tree.nodes[n].legal for n in tree.decision_ids}
    return {n: regret_match(learned.sums[n], m) for n, m in nodes.items() if m is not None}


def _deal_rivers(board4: np.ndarray, leaves: torch.Tensor, leaf_pots: torch.Tensor) -> _Rivers:
    dev = leaves.device
    river_cards = np.setdiff1d(np.arange(NUM_CARDS), board4)
    boards5 = np.column_stack([np.tile(board4, (TURN_LIVE_CARDS, 1)), river_cards])
    index = build_river_board_index(np.tile(boards5, (len(leaves), 1)), device=dev)
    turn_combos = torch.as_tensor(TURN_TO_RIVER_IDX, dtype=torch.long, device=dev)
    return _Rivers(leaves, leaf_pots[leaves, None], index, turn_combos)


def _split_leaves(
    board4: np.ndarray, spr: float, turn: RiverTree
) -> tuple[_Rivers, _Rivers, torch.Tensor]:
    """Rivers of the all-in leaves, of the leaves with chips left, and the latter's SPRs."""
    leaf_stakes = [turn.nodes[n].stakes for n in turn.showdown_ids]
    pots = 2.0 * torch.cat([s for s in leaf_stakes if s is not None])
    river_sprs = (spr + 0.5 - 0.5 * pots) / pots
    chips_left = river_sprs > ALL_IN_SPR
    if not chips_left.any():
        raise ValueError(f"The players have no chips left to bet: SPR {spr}")
    all_in = _deal_rivers(board4, (~chips_left).nonzero()[:, 0], pots)
    played = _deal_rivers(board4, chips_left.nonzero()[:, 0], pots)
    return all_in, played, river_sprs[chips_left].repeat_interleave(TURN_LIVE_CARDS)


def _river_reaches(rivers: _Rivers, turn_reaches: torch.Tensor) -> torch.Tensor:
    dealt = turn_reaches[rivers.leaves, 0][:, rivers.turn_combos]
    return dealt.reshape(-1, RIVER_COMBOS).gather(1, rivers.index.sorted_to_orig)


def _average_over_rivers(rivers: _Rivers, river_cfvs: torch.Tensor) -> torch.Tensor:
    n = len(rivers.leaves)
    cfvs = river_cfvs.gather(1, rivers.index.orig_to_sorted).reshape(n, -1)
    combos = rivers.turn_combos.reshape(1, -1).expand(n, -1)
    totals = cfvs.new_zeros((n, TURN_COMBOS)).scatter_add_(1, combos, cfvs)
    return rivers.pots * totals / RIVER_CHANCE_DENOM


def _leaf_values(
    all_in: _Rivers,
    played: _Rivers,
    play_rivers: _PlayRivers,
    r0: torch.Tensor,
    r1: torch.Tensor,
    player: int,
) -> torch.Tensor:
    """`LeafValues` of a turn whose leaves are shown down when all-in and played on otherwise."""
    out = torch.empty_like(r0)
    opp = _river_reaches(all_in, r1 if player == 0 else r0)
    half_pots = opp.new_full((all_in.index.batch_size,), 0.5)
    shown_down = eval_showdown_cfv(all_in.index, opp, half_pots)
    out[all_in.leaves, 0] = _average_over_rivers(all_in, shown_down)
    river_cfvs = play_rivers((_river_reaches(played, r0), _river_reaches(played, r1)), player)
    out[played.leaves, 0] = _average_over_rivers(played, river_cfvs)
    return out


@torch.no_grad()
def solve_turn_river(
    board4: np.ndarray,
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    *,
    iters: int = 250,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
) -> TurnRiverSolution:
    """Solve one HU turn spot and its rivers with DCFR+, for ranges [1128] on the reaches' device."""
    if board4.shape != (4,) or reach_p0.shape != (TURN_COMBOS,) or reach_p1.shape != (TURN_COMBOS,):
        raise ValueError(f"Expected a 4-card board and ranges of length {TURN_COMBOS}")
    r0, r1 = ((r / r.sum()).float()[None] for r in (reach_p0, reach_p1))
    dealt_mass = float((r0 * turn_valid_opp_mass(r1)).sum())
    if not dealt_mass > 0.0:
        raise ValueError("The ranges need two hands that can be dealt together")
    turn = build_river_tree(
        torch.tensor([spr], device=r0.device),
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=2,
    )
    all_in, played, river_sprs = _split_leaves(board4, spr, turn)
    river = build_river_tree(
        river_sprs,
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
    )
    learned, rivers_learned = _fresh(turn, TURN_COMBOS), _fresh(river, RIVER_COMBOS)

    def learn(iteration: int, reaches: _Reaches, player: int) -> torch.Tensor:
        state = (rivers_learned.regrets, rivers_learned.sums, rivers_learned.current)
        return dcfr_river_update(river, played.index, *state, reaches, player, iteration)

    for t in range(1, iters + 1):
        leaf = partial(_leaf_values, all_in, played, partial(learn, t))
        for player in (0, 1):
            state = (learned.regrets, learned.sums, learned.current)
            dcfr_street_update(turn, leaf, *state, (r0, r1), player, t)

    strategies, river_strategies = _average(turn, learned), _average(river, rivers_learned)

    def follow(best_response: bool, reaches: _Reaches, player: int) -> torch.Tensor:
        opp = reaches[1 - player]
        args = (river, played.index, river_strategies, opp, player)
        return eval_river_strategy(*args, best_response=best_response)

    average_play = partial(_leaf_values, all_in, played, partial(follow, False))
    best_play = partial(_leaf_values, all_in, played, partial(follow, True))
    cfv0 = eval_street_strategy(turn, average_play, strategies, r0, r1, 0)
    gain = best_response_gain(turn, best_play, strategies, r0, r1)
    return TurnRiverSolution(turn, strategies, float((r0 * cfv0).sum()) / dealt_mass, float(gain))


@torch.no_grad()
def turn_play_exploitability(
    board4: np.ndarray,
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    turn: RiverTree,
    strategies: _Tables,
    *,
    river_iters: int = 192,
) -> float:
    """Pot fraction a perfect opponent wins from one spot's turn play followed by solved rivers.

    Each river is solved for the ranges the turn play brings to it, as live search would. The
    opponent exploits both streets, so what `river_iters` leaves unsolved counts too. A hand
    missing from a player's range there wins extra, because the opponent does not expect it, so
    ranges of only a few hands score badly even at equilibrium.
    """
    r0, r1 = ((r / r.sum()).float()[None] for r in (reach_p0, reach_p1))
    all_in, played, river_sprs = _split_leaves(board4, spr, turn)
    leaf_reaches = [
        torch.stack([nodes[n] for n in turn.showdown_ids])
        for nodes in (propagate_reaches(turn, strategies, r, p) for p, r in enumerate((r0, r1)))
    ]
    reaches = [_river_reaches(played, r) for r in leaf_reaches]
    held = [r.sum(dim=1, keepdim=True) > 0 for r in reaches]
    # A line the turn play never takes says nothing about the range, so assume any hand.
    ranges = [torch.where(h, r, 1.0) for h, r in zip(held, reaches, strict=True)]
    to_combos = played.index.orig_to_sorted
    solved = solve_river_pbs(
        board4,
        river_sprs,
        *(r.gather(1, to_combos) for r in ranges),
        iters=river_iters,
        board_index=played.index,
    )

    def exploit_rivers(reaches: _Reaches, player: int) -> torch.Tensor:
        args = (solved.tree, played.index, solved.avg_strategies, reaches[1 - player], player)
        return eval_river_strategy(*args, best_response=True)

    best_play = partial(_leaf_values, all_in, played, exploit_rivers)
    return float(best_response_gain(turn, best_play, strategies, r0, r1))
