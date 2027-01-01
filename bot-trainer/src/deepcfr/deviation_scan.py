"""Tries another action wherever an engine acts, to find kinds of changes that win against it.

Against sound play no kind of change wins on average, however the hand goes on afterwards.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from itertools import chain

import numpy as np

from deepcfr.engine_match import MixingPlayer, StartEngine, play_hand, share_deals
from deepcfr.evaluator import sample_from_probs
from deepcfr.games.abstraction import can_seat_raise, min_raise_to_amount
from deepcfr.games.cards import format_card
from deepcfr.games.nlhe6max import apply_concrete_action
from deepcfr.games.nlhe6max_state import (
    BIG_BLIND,
    CALL_ACTION,
    FOLD_ACTION,
    VISIBLE_BOARD_CARDS,
    ActiveSeat,
    ConcreteAction,
    NLHEState,
    RaiseAction,
    Street,
    TerminalPhase,
)
from deepcfr.games.tables import TableBatch
from deepcfr.luck import Ranks, action_luck, rank_possible_boards

_RAISES_OF_POT = (0.5, 1.0, 2.0)
_NEARLY_ALL_IN = 0.85


@dataclass(frozen=True, slots=True)
class Deviation:
    """One decision where another action was tried than the one that the engine played."""

    deal: int
    players: int
    seat: int
    played: str
    instead: str
    choices: int  # other actions that could have been tried, each as likely
    gain_bb: float
    pot_bb: float
    hole: str
    board: str


@dataclass(frozen=True, slots=True)
class KindOfDeviation:
    played: str
    instead: str
    tries: int
    gain_bb_per_100: float  # over all hands of a player, each change made on its own
    ci95_bb_per_100: float


def _name(hand: NLHEState, action: ConcreteAction) -> str:
    if isinstance(action, RaiseAction):
        return "raise"
    if action == FOLD_ACTION:
        return "fold"
    return "call" if hand.current_bet > hand.street_bets[hand.acting_seat] else "check"


def _raises(hand: NLHEState) -> Iterator[tuple[str, ConcreteAction]]:
    seat, stack = hand.acting_seat, hand.seat_stack(hand.acting_seat)
    bet, all_in = hand.street_bets[seat], hand.street_bets[seat] + stack
    opponents = (player for s, player in enumerate(hand.seats) if s != seat)
    if not can_seat_raise(hand.can_reopen(seat), stack, hand.current_bet, bet) or not any(
        isinstance(player, ActiveSeat) for player in opponents
    ):
        return
    smallest = min_raise_to_amount(hand.current_bet, hand.last_raise_size, hand.big_blind)
    pot_after_call = hand.pot + hand.current_bet - bet
    for share in _RAISES_OF_POT:
        to = max(smallest, round(hand.current_bet + share * pot_after_call))
        if to < _NEARLY_ALL_IN * all_in:
            yield f"raise {share:g} pot", RaiseAction(to)
    yield "all-in", RaiseAction(all_in)


def _other_actions(hand: NLHEState, played: ConcreteAction) -> list[tuple[str, ConcreteAction]]:
    passive: list[tuple[str, ConcreteAction]] = [(_name(hand, CALL_ACTION), CALL_ACTION)]
    if passive[0][0] == "call":
        passive.append(("fold", FOLD_ACTION))
    return [(name, other) for name, other in (*passive, *_raises(hand)) if other != played]


@dataclass(frozen=True, slots=True)
class _Scan:
    engine: MixingPlayer
    street: Street
    seed: int

    def _result_after(
        self, hand: NLHEState, action: ConcreteAction, ranks: Ranks, deal: int
    ) -> float:
        """Chips that the player to act wins, without luck, when all play on like the engine."""
        after = apply_concrete_action(hand, action)
        rng = np.random.default_rng([self.seed, deal, len(hand.history)])
        won, luck = play_hand(after, [self.engine] * hand.num_seats, ranks, rng)
        luck += action_luck(ranks, hand.street, [after], [1.0], 0)
        return float(won[hand.acting_seat] - luck[hand.acting_seat])

    def visit(self, deal: int, hand: NLHEState) -> Iterator[Deviation]:
        """Let the engine play a hand against itself, and try one change at each decision."""
        if hand.stakes is not None:
            raise ValueError("deviations are scored in chips, so no hand can play for prizes")
        rng = np.random.default_rng([self.seed, deal, 0, 1])
        ranks = rank_possible_boards(hand, rng)
        while not isinstance(hand.phase, TerminalPhase) and hand.street <= self.street:
            strategy = self.engine.query_strategy(hand)
            chances = np.array([[choice.p for choice in strategy]])
            played = strategy[sample_from_probs(chances, rng)[0]].action
            if hand.street == self.street:
                others = _other_actions(hand, played)
                instead, other = others[rng.integers(len(others))]
                gain = self._result_after(hand, other, ranks, deal) - self._result_after(
                    hand, played, ranks, deal
                )
                yield Deviation(
                    deal=deal,
                    players=sum(chips > 0 for chips in hand.initial_stacks),
                    seat=hand.acting_seat,
                    played=_name(hand, played),
                    instead=instead,
                    choices=len(others),
                    gain_bb=gain / BIG_BLIND,
                    pot_bb=hand.pot / BIG_BLIND,
                    hole="".join(map(format_card, hand.hole[hand.acting_seat])),
                    board="".join(map(format_card, hand.board[: VISIBLE_BOARD_CARDS[hand.street]])),
                )
            hand = apply_concrete_action(hand, played)


def scan_deviations(
    start_engine: StartEngine, tables: TableBatch, street: Street, *, seed: int, workers: int
) -> list[Deviation]:
    """Try one change at every decision that the engine takes on a street against itself."""

    def play_share(deals: Iterator[tuple[int, NLHEState]]) -> list[Deviation]:
        with start_engine() as engine:
            scan = _Scan(engine, street, seed)
            return [found for deal, dealt in deals for found in scan.visit(deal, dealt)]

    found = chain(*share_deals(play_share, tables, seed=seed, workers=workers))
    return sorted(found, key=lambda deviation: deviation.deal)


def summarize_deviations(found: Sequence[Deviation], deals: int) -> list[KindOfDeviation]:
    """What each kind of change wins, best first. Decisions of one deal are not independent."""
    kinds: defaultdict[tuple[str, str], list[Deviation]] = defaultdict(list)
    for deviation in found:
        kinds[deviation.played, deviation.instead].append(deviation)

    def score(played: str, instead: str, tried: list[Deviation]) -> KindOfDeviation:
        gains = np.bincount(
            [deviation.deal for deviation in tried],
            [d.gain_bb * d.choices / d.players for d in tried],
            minlength=deals,
        )
        ci95 = 1.96 * float(gains.std(ddof=1)) / deals**0.5
        return KindOfDeviation(played, instead, len(tried), 100 * float(gains.mean()), 100 * ci95)

    scores = [score(*kind, tried) for kind, tried in kinds.items()]
    return sorted(scores, key=lambda kind: -kind.gain_bb_per_100)
