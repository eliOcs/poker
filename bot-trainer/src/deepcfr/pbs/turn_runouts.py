"""Turns with all their rivers, where every river learns its own play.

A flop solve plays its 49 turns after every line that leaves chips to bet. Covering those boards
and stacks in one batch cuts a 100 BB flop solve from 222 to 142 seconds on an RTX 3060 Ti.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from functools import partial

import numpy as np
import torch

from .river_solver import river_ends
from .river_terminals import RIVER_COMBOS, RiverBoardIndex, build_river_board_index
from .river_tree import (
    RiverTree,
    build_river_tree,
    drop_illegal_actions,
    group_by_legal_play,
    reachable_spots,
)
from .street_play import (
    Learned,
    Reaches,
    Tables,
    average_strategies,
    end_stakes,
    eval_strategy,
    learn_street,
    start_learning,
)
from .turn_features import NUM_CARDS, TURN_COMBOS, TURN_LIVE_CARDS, TURN_TO_RIVER_IDX
from .turn_oracle import RIVER_CHANCE_DENOM
from .turn_solver import LeafValues, street_ends

ALL_IN_SPR = 1e-5  # a smaller stack is only the rounding error of an all-in
_RIVERS_AT_ONCE = 1000  # a 100 BB flop peaks at 4.5 GB, against 6.1 GB with 4000, and is as fast

# Group of rivers, both players' reaches in them, player -> the player's river CFVs
PlayRivers = Callable[[int, Reaches, int], torch.Tensor]


@dataclass(frozen=True, slots=True)
class JointSolution:
    """Equilibrium strategies for one HU spot, solved together with every card still to come."""

    tree: RiverTree  # of the street to play
    strategies: Tables  # decision node -> [1, A, combos]
    ev_p0: float  # player 0's average win in pots, where 0 is half of the pot
    exploitability: float  # average pot fraction a perfect opponent wins across all streets


@dataclass(frozen=True, slots=True)
class _Rivers:
    """Rivers that allow the same betting: some turn lines, each on the same final boards."""

    lines: torch.Tensor  # [L] positions among the played turn lines
    cells: torch.Tensor  # [boards * 1081] turn card and turn combo of each river combo
    index: RiverBoardIndex  # of the boards
    tree: RiverTree  # batch L * boards


@dataclass(frozen=True, slots=True)
class TurnRunouts:
    """Turn play on some turn boards for each of S starting SPRs, and the rivers after it."""

    turn: RiverTree  # batch S * boards
    pots: torch.Tensor  # [leaves, S] in turn pots
    all_in: tuple[torch.Tensor, torch.Tensor]  # leaf and start of the lines that are all-in
    played: tuple[torch.Tensor, torch.Tensor]  # and of the lines with a river to play
    equity: torch.Tensor  # [boards, 1128, 1128] all-in wins less losses of a combo against another
    rivers: list[_Rivers]


@dataclass(frozen=True, slots=True)
class RunoutsLearned:
    """What the turns and each group of rivers have learned."""

    turn: Learned
    rivers: list[Learned]


def pots_and_sprs(tree: RiverTree, sprs: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    """Pot, in root pots, and SPR [leaves, B] where the street ends with both players still in."""
    pots = 2.0 * torch.stack([end_stakes(tree.nodes[n]) for n in tree.showdown_ids])
    return pots, (sprs + 0.5 - 0.5 * pots) / pots


def split_leaves(tree: RiverTree, leaf_sprs: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
    """Masks [leaves, B] of the lines that end all-in, and of those with chips left to bet."""
    can_happen = reachable_spots(tree)
    happens = torch.stack([can_happen[n] for n in tree.showdown_ids])
    chips_left = leaf_sprs > ALL_IN_SPR
    return happens & ~chips_left, happens & chips_left


def _all_in_equity(river_ranks: torch.Tensor, turn_combos: torch.Tensor) -> torch.Tensor:
    """Average over one turn's rivers of +1 where the row's combo wins and -1 where it loses."""
    # Combos holding the river card have no rank, and NaN keeps them out of every comparison.
    ranks = torch.full((TURN_LIVE_CARDS, TURN_COMBOS), torch.nan, device=turn_combos.device)
    ranks.scatter_(1, turn_combos, river_ranks.float())
    wins = torch.sign(ranks[:, :, None] - ranks[:, None, :]).nan_to_num_(0.0).sum(dim=0)
    first, second = np.triu_indices(TURN_LIVE_CARDS, 1)
    holds = np.zeros((TURN_COMBOS, TURN_LIVE_CARDS), dtype=np.float32)
    holds[np.arange(TURN_COMBOS), first] = holds[np.arange(TURN_COMBOS), second] = 1.0
    disjoint = torch.from_numpy(holds @ holds.T == 0.0).to(ranks.device)
    return wins * disjoint / RIVER_CHANCE_DENOM


def _final_boards(board4: np.ndarray) -> np.ndarray:
    rivers = np.setdiff1d(np.arange(NUM_CARDS), board4)
    return np.column_stack([np.tile(board4, (TURN_LIVE_CARDS, 1)), rivers])


def _deal_rivers(
    boards4: np.ndarray, dev: torch.device
) -> tuple[RiverBoardIndex, torch.Tensor, torch.Tensor]:
    """All final boards of some turns, the turn card and combo of their combos, and the equity."""
    index = build_river_board_index(np.concatenate([*map(_final_boards, boards4)]), device=dev)
    river_combos = torch.as_tensor(TURN_TO_RIVER_IDX, device=dev).repeat(len(boards4), 1)
    combos = river_combos.gather(1, index.sorted_to_orig)
    ranks = index.win_end.view(len(boards4), TURN_LIVE_CARDS, -1)
    equity = torch.stack([*map(_all_in_equity, ranks, combos.view_as(ranks))])
    turn_of_final = torch.arange(len(boards4), device=dev).repeat_interleave(TURN_LIVE_CARDS)
    return index, (turn_of_final[:, None] * TURN_COMBOS + combos).flatten(), equity


def deal_runouts(
    turn: RiverTree,
    boards4: np.ndarray,
    sprs: torch.Tensor,
    *,
    bet_fractions: tuple[float, ...],
    raise_fractions: tuple[float, ...],
) -> TurnRunouts:
    """Prepare the rivers after a turn tree whose batch is every SPR [S] on every board [T, 4]."""
    dev, n_boards = sprs.device, len(boards4)
    pots, river_sprs = pots_and_sprs(turn, sprs.repeat_interleave(n_boards))
    # Every board allows the same lines, so the first one speaks for all.
    all_in, played = (mask[:, ::n_boards] for mask in split_leaves(turn, river_sprs))
    if not played.any():
        raise ValueError(f"The players have no chips left to bet: SPR {sprs.tolist()}")
    line_sprs = river_sprs[:, ::n_boards][played]
    betting = partial(
        build_river_tree, bet_fractions=bet_fractions, raise_fractions=raise_fractions
    )
    groups = group_by_legal_play(betting(line_sprs))
    boards_at_once = max(1, _RIVERS_AT_ONCE // (TURN_LIVE_CARDS * max(map(len, groups))))
    equity, rivers = [], []
    for first in range(0, n_boards, boards_at_once):
        index, cells, board_equity = _deal_rivers(boards4[first : first + boards_at_once], dev)
        equity.append(board_equity)
        for lines in groups:
            tree = betting(line_sprs[lines].repeat_interleave(len(index.win_end)))
            here = first * TURN_COMBOS + cells
            rivers.append(_Rivers(lines, here, index, drop_illegal_actions(tree)))
    leaves = [mask.nonzero(as_tuple=True) for mask in (all_in, played)]
    (all_in_leaf, all_in_start), (leaf, start) = leaves
    return TurnRunouts(
        turn,
        pots[:, ::n_boards],
        (all_in_leaf, all_in_start),
        (leaf, start),
        torch.cat(equity),
        rivers,
    )


def turn_leaf_values(runouts: TurnRunouts, play_rivers: PlayRivers) -> LeafValues:
    """Exact equity where the turn ends all-in, and the average of its rivers' CFVs elsewhere."""
    n_boards, combos = runouts.equity.shape[:2]

    def values(r0: torch.Tensor, r1: torch.Tensor, player: int) -> torch.Tensor:
        by_start = [r.view(len(r), -1, n_boards, combos) for r in (r0, r1)]
        out = torch.zeros_like(by_start[0])
        opp = by_start[1 - player][runouts.all_in]
        shown_down = torch.einsum("tho,lto->lth", runouts.equity, opp)
        out[runouts.all_in] = 0.5 * runouts.pots[runouts.all_in][:, None, None] * shown_down

        p0, p1 = (r[runouts.played].flatten(1) for r in by_start)
        totals = torch.zeros_like(p0)
        for n, group in enumerate(runouts.rivers):
            dealt0, dealt1 = (
                r[group.lines][:, group.cells].reshape(-1, RIVER_COMBOS) for r in (p0, p1)
            )
            cfvs = play_rivers(n, (dealt0, dealt1), player).reshape(len(group.lines), -1)
            by_turn = totals.new_zeros((len(cfvs), totals.shape[1]))
            totals[group.lines] += by_turn.index_add_(1, group.cells, cfvs)
        pots = runouts.pots[runouts.played][:, None, None]
        out[runouts.played] = pots * totals.view(-1, n_boards, combos) / RIVER_CHANCE_DENOM
        return out.view_as(r0)

    return values


def start_runouts(runouts: TurnRunouts) -> RunoutsLearned:
    """Fresh play for the turns and all their rivers."""
    rivers = [start_learning(group.tree, RIVER_COMBOS) for group in runouts.rivers]
    return RunoutsLearned(start_learning(runouts.turn, TURN_COMBOS), rivers)


def learn_runouts(
    runouts: TurnRunouts, learned: RunoutsLearned, reaches: Reaches, player: int, iteration: int
) -> torch.Tensor:
    """Improve one player's turn and river play; return their turn CFVs before the update."""

    def learn(n: int, river_reaches: Reaches, player: int) -> torch.Tensor:
        group = runouts.rivers[n]
        ends = river_ends(group.tree, group.index)
        return learn_street(group.tree, ends, learned.rivers[n], river_reaches, player, iteration)

    ends = street_ends(runouts.turn, turn_leaf_values(runouts, learn))
    return learn_street(runouts.turn, ends, learned.turn, reaches, player, iteration)


def eval_rivers(
    runouts: TurnRunouts, learned: list[Learned], *, best_response: bool = False
) -> PlayRivers:
    """River CFVs of the average play, or of the player exploiting the opponent's average play."""

    def evaluate(n: int, reaches: Reaches, player: int) -> torch.Tensor:
        group = runouts.rivers[n]
        average = average_strategies(group.tree, learned[n])
        play = (group.tree, river_ends(group.tree, group.index), average, reaches)
        return eval_strategy(*play, player, best_response=best_response)

    return evaluate


def eval_runouts(
    runouts: TurnRunouts,
    learned: RunoutsLearned,
    reaches: Reaches,
    player: int,
    *,
    best_response: bool = False,
) -> torch.Tensor:
    """Turn CFVs of the average turn and river play, or of the player exploiting the opponent's."""
    rivers = eval_rivers(runouts, learned.rivers, best_response=best_response)
    ends = street_ends(runouts.turn, turn_leaf_values(runouts, rivers))
    average = average_strategies(runouts.turn, learned.turn)
    return eval_strategy(runouts.turn, ends, average, reaches, player, best_response=best_response)
