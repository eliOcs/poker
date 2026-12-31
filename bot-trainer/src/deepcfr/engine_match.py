"""Duplicate matches between two engines that answer requests, as the live bot does."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from itertools import chain
from threading import Event

import numpy as np

from deepcfr.arena import ConcretePlayer, SubprocessEnginePlayer
from deepcfr.games.icm import prize_values
from deepcfr.games.nlhe6max import apply_concrete_action
from deepcfr.games.nlhe6max_state import BIG_BLIND, NLHEState, TerminalPhase
from deepcfr.games.tables import TableBatch, deal_tables

StartEngine = Callable[[], SubprocessEnginePlayer]


@dataclass(frozen=True, slots=True)
class PlayedHand:
    """One hand of a deal, with the challenger in one seat and the baseline in the others.

    Tournament hands count what the challenger wins in prizes over what the baseline wins in the
    same seat, in big blinds worth an average share of the prizes.
    """

    deal: int
    seat: int
    button: int
    challenger_bb: float


@dataclass(frozen=True, slots=True)
class EngineMatch:
    hands: list[PlayedHand]
    challenger_decisions: Counter[tuple[int, str]]  # by street and source


def _play_hand(
    dealt: NLHEState, players: Sequence[ConcretePlayer], rng: np.random.Generator
) -> np.ndarray:
    """What every seat wins, in chips."""
    hand = dealt.clone()
    while not isinstance(hand.phase, TerminalPhase):
        action = players[hand.acting_seat].decide_concrete(hand, rng)
        apply_concrete_action(hand, action, in_place=True)
    return np.array(hand.phase.payoffs)


def play_deal(
    deal: int, dealt: NLHEState, challenger: ConcretePlayer, baseline: ConcretePlayer, seed: int
) -> Iterator[PlayedHand]:
    """Replay a deal with the challenger in each occupied seat.

    Every replay draws the same random numbers, so that two equal players score exactly zero.
    """
    stakes, num_seats = dealt.stakes, len(dealt.initial_stacks)

    def play(players: Sequence[ConcretePlayer]) -> np.ndarray:
        won = _play_hand(dealt, players, np.random.default_rng([seed, deal]))
        return won if stakes is None else prize_values(stakes, stakes.stacks + won)

    # Chips lost here also help players elsewhere, so equal players would not score zero in prizes.
    expected = np.zeros(num_seats) if stakes is None else play([baseline] * num_seats)
    for seat in np.flatnonzero(dealt.initial_stacks).tolist():
        players = [challenger if s == seat else baseline for s in range(num_seats)]
        won = float(play(players)[seat] - expected[seat])
        yield PlayedHand(deal, seat, dealt.button, won / BIG_BLIND)


def play_engine_match(
    start_challenger: StartEngine,
    start_baseline: StartEngine,
    tables: TableBatch,
    *,
    seed: int,
    workers: int,
) -> EngineMatch:
    """Play every table, sharing them between workers that each run their own two engines."""
    deals = list(enumerate(deal_tables(np.random.default_rng([seed, 0, 1]), tables)))

    failed = Event()

    def play_share(share: list[tuple[int, NLHEState]]) -> EngineMatch:
        hands: list[PlayedHand] = []
        try:
            with start_challenger() as challenger, start_baseline() as baseline:
                for deal, dealt in share:
                    if failed.is_set():
                        break
                    hands += play_deal(deal, dealt, challenger, baseline, seed)
                return EngineMatch(hands, challenger.decisions)
        except BaseException:
            failed.set()
            raise

    with ThreadPoolExecutor(workers) as pool:
        shares = list(pool.map(play_share, (deals[first::workers] for first in range(workers))))
    hands = sorted(chain(*(share.hands for share in shares)), key=lambda hand: hand.deal)
    decisions = sum((share.challenger_decisions for share in shares), Counter())
    return EngineMatch(hands, decisions)
