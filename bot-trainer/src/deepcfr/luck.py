"""How much of a hand's result was luck, so that matches need fewer deals (after AIVAT).

Every card and every action is compared with the average of what could have come instead. An
action's average uses the player's own probabilities, and a position is worth what each player
gets if nobody bets again. That guess need not be right: any guess leaves the average result
unchanged, and a good one takes out more noise.
"""

from __future__ import annotations

from collections.abc import Sequence
from itertools import combinations

import numpy as np

from deepcfr.games.cards import evaluate_7cards_batch
from deepcfr.games.nlhe6max_state import (
    VISIBLE_BOARD_CARDS,
    FoldedSeat,
    NLHEState,
    Street,
    TerminalPhase,
)

_PREFLOP_BOARDS = 20_000
# Strengths [boards, seats] on the boards that can follow each street
Ranks = tuple[np.ndarray, ...]

_STREETS: tuple[Street, ...] = (0, 1, 2, 3)


def _possible_boards(dealt: NLHEState, street: Street, rng: np.random.Generator) -> np.ndarray:
    """Final boards [N, 5] that can follow a street: all of them, or a sample before the flop."""
    visible = dealt.board[: VISIBLE_BOARD_CARDS[street]]
    known = [*visible, *(card for hole in dealt.hole for card in hole)]
    live = np.setdiff1d(np.arange(52), known)
    if street == 0:
        order = rng.random((_PREFLOP_BOARDS, len(live)))
        return live[np.argpartition(order, 5, axis=1)[:, :5]]
    runouts = np.array(list(combinations(live.tolist(), 5 - len(visible))), dtype=np.int64)
    return np.column_stack([np.tile(visible, (len(runouts), 1)), runouts])


def _rank_hands(dealt: NLHEState, boards: np.ndarray) -> np.ndarray:
    """Strength [N, seats] of every player's hand on each board."""
    cards = np.empty((len(boards), len(dealt.hole), 7), dtype=np.int32)
    cards[:, :, :2] = dealt.hole
    cards[:, :, 2:] = boards[:, None]
    return evaluate_7cards_batch(cards)


def _checked_down(hand: NLHEState, ranks: np.ndarray) -> np.ndarray:
    """Chips that every seat wins on average if the hand is shown down for the bets made so far."""
    bets = np.array(hand.total_bets, dtype=np.float64)
    live = np.array([not isinstance(seat, FoldedSeat) for seat in hand.seats])
    won, paid = np.zeros(len(bets)), 0.0
    for level in np.unique(bets[live]):
        layer = (bets.clip(max=level) - paid).clip(min=0.0).sum()
        strength = np.where(live & (bets >= level), ranks, -1)
        winners = strength == strength.max(axis=1, keepdims=True)
        won += layer * (winners / winners.sum(axis=1, keepdims=True)).mean(axis=0)
        paid = level
    return won - bets


def rank_possible_boards(dealt: NLHEState, rng: np.random.Generator) -> Ranks:
    """The strengths that `action_luck` needs, which all replays of a deal share."""
    return tuple(_rank_hands(dealt, _possible_boards(dealt, s, rng)) for s in _STREETS)


def action_luck(
    ranks: Ranks, street: Street, after: Sequence[NLHEState], probs: Sequence[float], chosen: int
) -> np.ndarray:
    """Chips that every seat gained by luck when a player acted and any new cards came.

    `after` holds the hand after each action that the player takes with chance `probs`.
    """
    expected = np.average(
        [_checked_down(hand, ranks[street]) for hand in after], axis=0, weights=probs
    )
    hand = after[chosen]
    if isinstance(hand.phase, TerminalPhase):
        return hand.phase.payoffs - expected
    return _checked_down(hand, ranks[hand.street]) - expected
