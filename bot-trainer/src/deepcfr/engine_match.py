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
from deepcfr.games.nlhe6max import apply_concrete_action
from deepcfr.games.nlhe6max_state import BIG_BLIND, NLHEState, TerminalPhase
from deepcfr.games.tables import TableBatch, deal_tables

StartEngine = Callable[[], SubprocessEnginePlayer]


@dataclass(frozen=True, slots=True)
class PlayedHand:
    """One hand of a deal, with the challenger in one seat and the baseline in the others."""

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
) -> list[int]:
    hand = dealt.clone()
    while not isinstance(hand.phase, TerminalPhase):
        action = players[hand.acting_seat].decide_concrete(hand, rng)
        apply_concrete_action(hand, action, in_place=True)
    return hand.phase.payoffs


def play_deal(
    deal: int, dealt: NLHEState, challenger: ConcretePlayer, baseline: ConcretePlayer, seed: int
) -> Iterator[PlayedHand]:
    """Replay a deal with the challenger in each occupied seat.

    Every replay draws the same random numbers, so that two equal players score exactly zero.
    """
    seats = range(len(dealt.initial_stacks))
    for seat in seats:
        if dealt.initial_stacks[seat] == 0:
            continue
        players = [challenger if s == seat else baseline for s in seats]
        payoffs = _play_hand(dealt, players, np.random.default_rng([seed, deal]))
        yield PlayedHand(deal, seat, dealt.button, payoffs[seat] / BIG_BLIND)


def play_engine_match(
    start_challenger: StartEngine,
    start_baseline: StartEngine,
    tables: TableBatch,
    *,
    seed: int,
    workers: int,
) -> EngineMatch:
    """Play every table, sharing them between workers that each run their own two engines."""
    deals = list(enumerate(deal_tables(np.random.default_rng(seed), tables)))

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
