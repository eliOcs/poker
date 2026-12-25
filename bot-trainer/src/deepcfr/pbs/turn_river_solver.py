"""Joint HU turn+river solver: every river keeps its own strategy instead of a network estimate."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch

from .river_solver import river_ends
from .river_tree import RiverTree, build_river_tree
from .street_play import Reaches, Tables, average_strategies, learn_street, propagate_reaches
from .turn_features import TURN_COMBOS, turn_valid_opp_mass
from .turn_runouts import (
    deal_runouts,
    eval_rivers,
    eval_runouts,
    learn_runouts,
    start_runouts,
    turn_leaf_values,
)
from .turn_solver import best_response_gain


@dataclass(frozen=True, slots=True)
class TurnRiverSolution:
    """Equilibrium turn strategies for one HU spot, solved together with all 48 rivers."""

    tree: RiverTree
    turn_strategies: Tables  # node -> [1, A, 1128]
    ev_p0: float  # player 0's average win in pots, where 0 is half of the pot
    exploitability: float  # average pot fraction a perfect opponent wins across both streets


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
    spr_t = torch.tensor([spr], device=r0.device)
    turn = build_river_tree(
        spr_t, bet_fractions=bet_fractions, raise_fractions=raise_fractions, max_raises=2
    )
    runouts = deal_runouts(
        turn, board4, spr_t, bet_fractions=bet_fractions, raise_fractions=raise_fractions
    )
    learned = start_runouts(runouts)
    for t in range(1, iters + 1):
        for player in (0, 1):
            learn_runouts(runouts, learned, (r0, r1), player, t)

    ev_p0 = float((r0 * eval_runouts(runouts, learned, (r0, r1), 0)).sum()) / dealt_mass
    exploited = sum(
        float((r * eval_runouts(runouts, learned, (r0, r1), p, best_response=True)).sum())
        for p, r in enumerate((r0, r1))
    )
    strategies = average_strategies(turn, learned.turn)
    return TurnRiverSolution(turn, strategies, ev_p0, 0.5 * exploited / dealt_mass)


def _assumed_range(reach: torch.Tensor) -> torch.Tensor:
    # A line the play never takes says nothing about the range, so assume any hand.
    held = reach.sum(dim=1, keepdim=True)
    return torch.where(held > 0, reach / held.clamp_min(1e-30), 1.0 / reach.shape[1])


@torch.no_grad()
def turn_play_exploitability(
    board4: np.ndarray,
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    turn: RiverTree,
    strategies: Tables,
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
    spr_t = torch.tensor([spr], device=r0.device)
    runouts = deal_runouts(turn, board4, spr_t, bet_fractions=(0.5, 1.0), raise_fractions=(1.0,))
    rivers = start_runouts(runouts).rivers
    leaf0, leaf1 = (
        torch.stack([nodes[n] for n in turn.showdown_ids])
        for nodes in (propagate_reaches(turn, strategies, r, p) for p, r in enumerate((r0, r1)))
    )

    def solve(n: int, reaches: Reaches, player: int) -> torch.Tensor:
        group = runouts.rivers[n]
        ranges = (_assumed_range(reaches[0]), _assumed_range(reaches[1]))
        ends = river_ends(group.tree, runouts.index)
        for t in range(1, river_iters + 1):
            for p in (0, 1):
                learn_street(group.tree, ends, rivers[n], ranges, p, t)
        return torch.zeros_like(reaches[player])

    turn_leaf_values(runouts, solve)(leaf0, leaf1, 0)
    best_play = turn_leaf_values(runouts, eval_rivers(runouts, rivers, best_response=True))
    return float(best_response_gain(turn, best_play, strategies, r0, r1))
