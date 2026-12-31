"""Finds hands that would do better raised than folded before the flop, when all others play like us.

A raise is taken to win nothing once anybody stays in, so every gain is a lower limit.
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass

import numpy as np

from deepcfr.engine_match import MixingPlayer
from deepcfr.games.abstraction import can_seat_raise, min_raise_to_amount
from deepcfr.games.nlhe6max import apply_concrete_action
from deepcfr.games.nlhe6max_state import (
    BIG_BLIND,
    FOLD_ACTION,
    AllInSeat,
    CallRecord,
    FoldedSeat,
    NLHEState,
    RaiseAction,
    RaiseRecord,
    TerminalPhase,
)
from deepcfr.preflop_classes import deal_classes, first_decision, play_every_class

_RAISES_OF_BET = (2.5, 3.0, 4.0, 6.5)
_BATCHES = 20


@dataclass(frozen=True, slots=True)
class WeakSpot:
    line: str
    seat: int  # places after the button
    raise_bb: float
    folds: float  # how often everybody folds to the raise
    folds_needed: float
    gain_bb: float  # each time, over folding
    ci95_bb: float
    gain_bb_per_100: float  # over all hands of one player


def _describe(hand: NLHEState) -> str:
    def word(action: object) -> str:
        if isinstance(action, RaiseRecord):
            return f"raise {action.to / BIG_BLIND:g}"
        return "call" if isinstance(action, CallRecord) else "fold"

    return ", ".join(word(record.action) for record in hand.history) or "first to act"


def _raise_sizes(hand: NLHEState) -> list[int]:
    """From the smallest legal raise to one that puts every opponent all-in."""
    raiser = hand.acting_seat
    stacks = {
        seat: hand.street_bets[seat] + hand.seat_stack(seat)
        for seat, player in enumerate(hand.seats)
        if not isinstance(player, FoldedSeat)
    }
    deepest_opponent = max(stack for seat, stack in stacks.items() if seat != raiser)
    smallest = min_raise_to_amount(hand.current_bet, hand.last_raise_size, hand.big_blind)
    largest = min(stacks[raiser], max(smallest, deepest_opponent))
    sizes = {round(times * hand.current_bet) for times in _RAISES_OF_BET} | {smallest}
    return sorted({size for size in sizes if smallest <= size < largest} | {largest})


@dataclass(slots=True)
class _Scan:
    engine: MixingPlayer
    held: np.ndarray  # class of hand [deals, seats]
    min_chance: float

    def _everyone_folds(self, raised: NLHEState, reach: np.ndarray) -> tuple[np.ndarray, int]:
        """Chance in every deal that all others fold, and what the raiser then wins."""
        raiser = raised.history[-1].seat
        while not isinstance(raised.phase, TerminalPhase):
            strategy = play_every_class(self.engine, raised)
            if FOLD_ACTION not in strategy:
                return np.zeros_like(reach), 0
            reach = reach * strategy[FOLD_ACTION][self.held[:, raised.acting_seat]]
            raised = apply_concrete_action(raised, FOLD_ACTION)
        return reach, raised.phase.payoffs[raiser]

    def _weigh_raise(self, hand: NLHEState, to: int, reach: np.ndarray) -> tuple[float, WeakSpot]:
        """The gain on one half of the deals, to choose by, and the spot scored on the other."""
        raiser = hand.acting_seat
        folded, payoff = self._everyone_folds(apply_concrete_action(hand, RaiseAction(to)), reach)
        risked = (to - hand.street_bets[raiser]) / BIG_BLIND
        won = (payoff + hand.total_bets[raiser]) / BIG_BLIND
        folds_by_batch, reached_by_batch = (
            np.array([half.reshape(_BATCHES, -1).sum(axis=1) for half in np.split(x, 2)])
            for x in (folded, reach)
        )
        reached = reached_by_batch.sum(axis=1)
        if not reached.all():
            raise ValueError(f"too few deals to score a raise after: {_describe(hand)}")
        choice_folds, folds = folds_by_batch.sum(axis=1) / reached
        gain = folds * (won + risked) - risked
        # Not a ratio for each batch, because the hand may never get here in some of them.
        unexpected_folds = folds_by_batch[1] - folds * reached_by_batch[1]
        noise = np.std(unexpected_folds, ddof=1) / reached_by_batch[1].mean() * (won + risked)
        players = self.held.shape[1]
        return choice_folds * (won + risked) - risked, WeakSpot(
            line=_describe(hand),
            seat=raiser,
            raise_bb=to / BIG_BLIND,
            folds=float(folds),
            folds_needed=risked / (won + risked),
            gain_bb=float(gain),
            ci95_bb=float(1.96 * noise / _BATCHES**0.5),
            gain_bb_per_100=float(100.0 * reach[len(reach) // 2 :].mean() * gain / players),
        )

    def _best_raise(self, hand: NLHEState, reach: np.ndarray) -> WeakSpot | None:
        seat = hand.acting_seat
        can_raise = can_seat_raise(
            hand.can_reopen(seat), hand.seat_stack(seat), hand.current_bet, hand.street_bets[seat]
        )
        # Nobody can make a player who is all-in fold.
        if not can_raise or any(isinstance(other, AllInSeat) for other in hand.seats):
            return None
        raises = [self._weigh_raise(hand, to, reach) for to in _raise_sizes(hand)]
        return max(raises, key=lambda raised: raised[0])[1]

    def visit(self, hand: NLHEState, reach: np.ndarray) -> Iterator[WeakSpot]:
        """Every spot from here on that comes up often enough, given each deal's chance so far."""
        if hand.street > 0 or isinstance(hand.phase, TerminalPhase):
            return
        strategy = play_every_class(self.engine, hand)
        for action, chances in strategy.items():
            reach_after = reach * chances[self.held[:, hand.acting_seat]]
            if reach_after.mean() < self.min_chance:
                continue
            if action == FOLD_ACTION:
                spot = self._best_raise(hand, reach_after)
                if spot is not None:
                    yield spot
            yield from self.visit(apply_concrete_action(hand, action), reach_after)


def scan_raises(
    engine: MixingPlayer, stacks_bb: Sequence[float], *, deals: int, min_chance: float, seed: int
) -> Iterator[WeakSpot]:
    """The best raise in every spot where the engine folds, for stacks in order from the button."""
    held = deal_classes(len(stacks_bb), 2 * _BATCHES * deals, np.random.default_rng(seed))
    scan = _Scan(engine, held, min_chance)
    return scan.visit(first_decision(stacks_bb), np.ones(len(held)))
