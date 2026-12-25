"""One turn with all its rivers, where every river learns its own play."""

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

# Group of rivers, both players' reaches in them, player -> the player's river CFVs
PlayRivers = Callable[[int, Reaches, int], torch.Tensor]


@dataclass(frozen=True, slots=True)
class _Rivers:
    """Rivers that allow the same betting: some turn lines, each with all 48 river cards."""

    lines: torch.Tensor  # [L] positions among the played turn lines
    tree: RiverTree  # batch L * 48


@dataclass(frozen=True, slots=True)
class TurnRunouts:
    """The betting on one turn, and what can follow it."""

    turn: RiverTree
    pots: torch.Tensor  # [leaves, 1] in turn pots
    all_in: torch.Tensor  # leaves
    played: torch.Tensor  # leaves with a river to play
    equity: torch.Tensor  # [1128, 1128] all-in wins less losses of a combo against another
    index: RiverBoardIndex  # of the 48 final boards
    turn_combos: torch.Tensor  # [48 * 1081] turn combo of each river combo
    rivers: list[_Rivers]


@dataclass(frozen=True, slots=True)
class RunoutsLearned:
    """What the turn and each group of rivers have learned."""

    turn: Learned
    rivers: list[Learned]


def _all_in_equity(river_ranks: torch.Tensor, turn_combos: torch.Tensor) -> torch.Tensor:
    """Average over the rivers of +1 where the row's combo wins and -1 where it loses."""
    # Combos holding the river card have no rank, and NaN keeps them out of every comparison.
    ranks = torch.full((TURN_LIVE_CARDS, TURN_COMBOS), torch.nan, device=turn_combos.device)
    ranks.scatter_(1, turn_combos, river_ranks.float())
    wins = torch.sign(ranks[:, :, None] - ranks[:, None, :]).nan_to_num_(0.0).sum(dim=0)
    first, second = np.triu_indices(TURN_LIVE_CARDS, 1)
    holds = np.zeros((TURN_COMBOS, TURN_LIVE_CARDS), dtype=np.float32)
    holds[np.arange(TURN_COMBOS), first] = holds[np.arange(TURN_COMBOS), second] = 1.0
    disjoint = torch.from_numpy(holds @ holds.T == 0.0).to(ranks.device)
    return wins * disjoint / RIVER_CHANCE_DENOM


def deal_runouts(
    turn: RiverTree,
    board4: np.ndarray,
    spr: torch.Tensor,
    *,
    bet_fractions: tuple[float, ...],
    raise_fractions: tuple[float, ...],
) -> TurnRunouts:
    """Prepare the rivers after the turn tree of one spot with this SPR [1]."""
    dev = spr.device
    pots = 2.0 * torch.stack([end_stakes(turn.nodes[n]) for n in turn.showdown_ids])
    river_sprs = ((spr + 0.5 - 0.5 * pots) / pots)[:, 0]
    can_happen = reachable_spots(turn)
    happens = torch.stack([can_happen[n][0] for n in turn.showdown_ids])
    chips_left = river_sprs > ALL_IN_SPR
    played = (happens & chips_left).nonzero()[:, 0]
    if len(played) == 0:
        raise ValueError(f"The players have no chips left to bet: SPR {float(spr)}")

    river_cards = np.setdiff1d(np.arange(NUM_CARDS), board4)
    finals = np.column_stack([np.tile(board4, (TURN_LIVE_CARDS, 1)), river_cards])
    index = build_river_board_index(finals, device=dev)
    combos = torch.as_tensor(TURN_TO_RIVER_IDX, device=dev).gather(1, index.sorted_to_orig)

    betting = partial(
        build_river_tree, bet_fractions=bet_fractions, raise_fractions=raise_fractions
    )
    rivers = []
    for lines in group_by_legal_play(betting(river_sprs[played])):
        tree = betting(river_sprs[played[lines]].repeat_interleave(TURN_LIVE_CARDS))
        rivers.append(_Rivers(lines, drop_illegal_actions(tree)))
    return TurnRunouts(
        turn,
        pots,
        (happens & ~chips_left).nonzero()[:, 0],
        played,
        _all_in_equity(index.win_end, combos),
        index,
        combos.flatten(),
        rivers,
    )


def turn_leaf_values(runouts: TurnRunouts, play_rivers: PlayRivers) -> LeafValues:
    """Exact equity where the turn ends all-in, and the average of its rivers' CFVs elsewhere."""

    def values(r0: torch.Tensor, r1: torch.Tensor, player: int) -> torch.Tensor:
        out = torch.zeros_like(r0)
        opp = (r1 if player == 0 else r0)[runouts.all_in, 0]
        shown_down = opp @ runouts.equity.T
        out[runouts.all_in, 0] = 0.5 * runouts.pots[runouts.all_in] * shown_down
        for n, group in enumerate(runouts.rivers):
            leaves = runouts.played[group.lines]
            dealt0, dealt1 = (
                r[leaves, 0][:, runouts.turn_combos].reshape(-1, RIVER_COMBOS) for r in (r0, r1)
            )
            cfvs = play_rivers(n, (dealt0, dealt1), player).reshape(len(leaves), -1)
            totals = cfvs.new_zeros((len(leaves), TURN_COMBOS))
            totals.index_add_(1, runouts.turn_combos, cfvs)
            out[leaves, 0] = runouts.pots[leaves] * totals / RIVER_CHANCE_DENOM
        return out

    return values


def start_runouts(runouts: TurnRunouts) -> RunoutsLearned:
    """Fresh play for the turn and all its rivers."""
    rivers = [start_learning(group.tree, RIVER_COMBOS) for group in runouts.rivers]
    return RunoutsLearned(start_learning(runouts.turn, TURN_COMBOS), rivers)


def learn_runouts(
    runouts: TurnRunouts, learned: RunoutsLearned, reaches: Reaches, player: int, iteration: int
) -> torch.Tensor:
    """Improve one player's turn and river play; return their turn CFVs before the update."""

    def learn(n: int, river_reaches: Reaches, player: int) -> torch.Tensor:
        group = runouts.rivers[n]
        ends = river_ends(group.tree, runouts.index)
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
        play = (group.tree, river_ends(group.tree, runouts.index), average, reaches)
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
