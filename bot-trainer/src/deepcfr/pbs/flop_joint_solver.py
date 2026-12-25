"""Joint HU flop+turn+river solver: every turn and river keeps its own strategy."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from functools import partial

import numpy as np
import torch

from .flop_features import FLOP_COMBOS, FLOP_TO_TURN_IDX, flop_valid_opp_mass
from .flop_oracle import TURN_CHANCE_DENOM
from .river_tree import RiverTree, build_river_tree
from .street_play import (
    EndValues,
    Reaches,
    average_strategies,
    eval_strategy,
    learn_street,
    start_learning,
)
from .turn_features import NUM_CARDS, TURN_COMBOS
from .turn_runouts import (
    JointSolution,
    TurnRunouts,
    deal_runouts,
    eval_runouts,
    learn_runouts,
    pots_and_sprs,
    split_leaves,
    start_runouts,
)
from .turn_solver import street_ends

# Both players' reaches on one turn after one line, player -> the player's turn CFVs
_PlayTurn = Callable[[Reaches, int], torch.Tensor]


@dataclass(frozen=True, slots=True)
class _Flop:
    """One flop and everything that can follow it."""

    tree: RiverTree
    pots: torch.Tensor  # [leaves, 1] in flop pots
    all_in: torch.Tensor  # leaves
    played: torch.Tensor  # leaves with a turn to play
    turn_combos: torch.Tensor  # [49, 1128] flop combo of each turn combo
    equity: torch.Tensor  # [1176, 1176] all-in wins less losses of a combo against another
    turns: list[TurnRunouts]  # every turn card after the first played line, then after the next


def _deal_flop(
    board3: np.ndarray,
    spr: torch.Tensor,
    bet_fractions: tuple[float, ...],
    raise_fractions: tuple[float, ...],
) -> _Flop:
    betting = partial(
        build_river_tree,
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=2,
    )
    tree = betting(spr)
    pots, turn_sprs = pots_and_sprs(tree, spr)
    all_in, played = (mask[:, 0].nonzero()[:, 0] for mask in split_leaves(tree, turn_sprs))
    if len(played) == 0:
        raise ValueError(f"The players have no chips left to bet: SPR {float(spr)}")
    turn_cards = np.setdiff1d(np.arange(NUM_CARDS), board3)
    boards4 = np.column_stack([np.tile(board3, (len(turn_cards), 1)), turn_cards])
    turns = [
        deal_runouts(
            betting(turn_spr),
            board4,
            turn_spr,
            bet_fractions=bet_fractions,
            raise_fractions=raise_fractions,
        )
        for turn_spr in turn_sprs[played]
        for board4 in boards4
    ]
    turn_combos = torch.as_tensor(FLOP_TO_TURN_IDX, device=spr.device)
    equity = torch.zeros((FLOP_COMBOS, FLOP_COMBOS), device=spr.device)
    for combos, turn in zip(turn_combos, turns, strict=False):
        equity[combos[:, None], combos[None]] += turn.equity / TURN_CHANCE_DENOM
    return _Flop(tree, pots, all_in, played, turn_combos, equity, turns)


def _flop_ends(flop: _Flop, play_turns: list[_PlayTurn]) -> EndValues:
    """Exact equity where the flop ends all-in, and the average of its turns' CFVs elsewhere."""

    def leaf_values(r0: torch.Tensor, r1: torch.Tensor, player: int) -> torch.Tensor:
        out = torch.zeros_like(r0)
        opp = (r1 if player == 0 else r0)[flop.all_in, 0]
        out[flop.all_in, 0] = 0.5 * flop.pots[flop.all_in] * (opp @ flop.equity.T)
        dealt0, dealt1 = (
            r[flop.played, 0][:, flop.turn_combos].reshape(-1, TURN_COMBOS) for r in (r0, r1)
        )
        cfvs = torch.cat(
            [play((dealt0[[n]], dealt1[[n]]), player) for n, play in enumerate(play_turns)]
        ).reshape(len(flop.played), -1)
        totals = cfvs.new_zeros((len(cfvs), FLOP_COMBOS))
        totals.index_add_(1, flop.turn_combos.flatten(), cfvs)
        out[flop.played, 0] = flop.pots[flop.played] * totals / TURN_CHANCE_DENOM
        return out

    return street_ends(flop.tree, leaf_values)


@torch.no_grad()
def solve_flop_turn_river(
    board3: np.ndarray,
    spr: float,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    *,
    iters: int = 250,
    bet_fractions: tuple[float, ...] = (0.75,),
    raise_fractions: tuple[float, ...] = (),
) -> JointSolution:
    """Solve one HU flop with every turn and river, for ranges [1176] on the reaches' device."""
    if board3.shape != (3,) or reach_p0.shape != (FLOP_COMBOS,) or reach_p1.shape != (FLOP_COMBOS,):
        raise ValueError(f"Expected a 3-card board and ranges of length {FLOP_COMBOS}")
    r0, r1 = ((r / r.sum()).float()[None] for r in (reach_p0, reach_p1))
    dealt_mass = float((r0 * flop_valid_opp_mass(r1)).sum())
    if not dealt_mass > 0.0:
        raise ValueError("The ranges need two hands that can be dealt together")
    flop = _deal_flop(board3, torch.tensor([spr], device=r0.device), bet_fractions, raise_fractions)
    learned = start_learning(flop.tree, FLOP_COMBOS)
    turns = [(turn, start_runouts(turn)) for turn in flop.turns]
    for t in range(1, iters + 1):
        ends = _flop_ends(flop, [partial(learn_runouts, *turn, iteration=t) for turn in turns])
        for player in (0, 1):
            learn_street(flop.tree, ends, learned, (r0, r1), player, t)

    strategies = average_strategies(flop.tree, learned)

    def win(player: int, *, best_response: bool) -> float:
        play_turns = [partial(eval_runouts, *turn, best_response=best_response) for turn in turns]
        play = (flop.tree, _flop_ends(flop, play_turns), strategies, (r0, r1))
        cfvs = eval_strategy(*play, player, best_response=best_response)
        return float(((r0, r1)[player] * cfvs).sum()) / dealt_mass

    exploitability = 0.5 * (win(0, best_response=True) + win(1, best_response=True))
    return JointSolution(flop.tree, strategies, win(0, best_response=False), exploitability)
