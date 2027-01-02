"""Duplicate matches between two engines that answer requests, as the live bot does."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from itertools import chain
from threading import Event
from typing import Protocol, Self

import numpy as np
import torch

from deepcfr.arena import EngineChoice, SubprocessEnginePlayer
from deepcfr.evaluator import sample_from_probs
from deepcfr.games.icm import prize_values
from deepcfr.games.nlhe6max import abstract_action_to_concrete, apply_concrete_action
from deepcfr.games.nlhe6max_state import BIG_BLIND, NLHEState, TerminalPhase
from deepcfr.games.tables import TableBatch, deal_tables
from deepcfr.luck import Ranks, action_luck, rank_possible_boards
from deepcfr.rnad import (
    ActionSequenceTransformer,
    collate_sequences,
    encode_action_sequences_batch,
    rnad_policy,
)

StartEngine = Callable[[], SubprocessEnginePlayer]


class MixingPlayer(Protocol):
    """A player that tells how likely it is to take each action."""

    def query_strategy(self, state: NLHEState) -> list[EngineChoice]: ...


class Challenger(MixingPlayer, Protocol):
    """A player with something to close after a match, which counts its own decisions."""

    decisions: Counter[tuple[int, str]]  # by street and source

    def __enter__(self) -> Self: ...

    def __exit__(self, *_exc: object) -> None: ...


class NetworkPlayer:
    """Plays an RNaD network alone, without the searches of the live engine."""

    def __init__(self, net: ActionSequenceTransformer) -> None:
        self._net = net
        self.decisions: Counter[tuple[int, str]] = Counter()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_exc: object) -> None:
        pass

    @torch.no_grad()
    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        self.decisions[state.street, "network"] += 1
        legal = state.legal_actions()
        sequence = encode_action_sequences_batch([state], [legal])
        infosets = list(collate_sequences(sequence, torch.device("cpu")))
        probs = rnad_policy(self._net)(infosets, torch.tensor([legal.mask()]))[0].tolist()
        return [
            EngineChoice(abstract_action_to_concrete(state, action.action_id, legal), p)
            for action in legal.actions
            if (p := probs[action.action_id]) > 0.0
        ]


@dataclass(frozen=True, slots=True)
class PlayedHand:
    """One hand of a deal, with the challenger in one seat and the baseline in the others.

    Tournament hands count what the challenger wins in prizes over what the baseline wins in the
    same seat, in big blinds worth an average share of the prizes. Luck averages zero, so taking it
    out changes only how much the results vary.
    """

    deal: int
    seat: int
    button: int
    challenger_bb: float
    luck_bb: float


@dataclass(frozen=True, slots=True)
class EngineMatch:
    hands: list[PlayedHand]
    challenger_decisions: Counter[tuple[int, str]]  # by street and source


def play_hand(
    hand: NLHEState, players: Sequence[MixingPlayer], ranks: Ranks, rng: np.random.Generator
) -> tuple[np.ndarray, np.ndarray]:
    """Chips that every seat wins from here on, and how many of them by luck."""
    luck = np.zeros(len(players))
    while not isinstance(hand.phase, TerminalPhase):
        strategy = players[hand.acting_seat].query_strategy(hand)
        probs = [choice.p for choice in strategy]
        chosen = sample_from_probs(np.array([probs]), rng)[0]
        after = [apply_concrete_action(hand, choice.action) for choice in strategy]
        luck += action_luck(ranks, hand.street, after, probs, chosen)
        hand = after[chosen]
    return np.array(hand.phase.payoffs), luck


def play_deal(
    deal: int, dealt: NLHEState, challenger: MixingPlayer, baseline: MixingPlayer, seed: int
) -> Iterator[PlayedHand]:
    """Replay a deal with the challenger in each occupied seat.

    Every replay draws the same random numbers, so that two equal players score exactly zero.
    """
    stakes, num_seats = dealt.stakes, len(dealt.initial_stacks)
    ranks = rank_possible_boards(dealt, np.random.default_rng([seed, deal, 1]))

    def play(players: Sequence[MixingPlayer]) -> np.ndarray:
        won, luck = play_hand(dealt, players, ranks, np.random.default_rng([seed, deal]))
        return np.array(
            [won if stakes is None else prize_values(stakes, stakes.stacks + won), luck]
        )

    # Chips lost here also help players elsewhere, so equal players would not score zero in prizes.
    expected = np.zeros((2, num_seats)) if stakes is None else play([baseline] * num_seats)
    for seat in np.flatnonzero(dealt.initial_stacks).tolist():
        players = [challenger if s == seat else baseline for s in range(num_seats)]
        won_bb, luck_bb = ((play(players) - expected)[:, seat] / BIG_BLIND).tolist()
        yield PlayedHand(deal, seat, dealt.button, won_bb, luck_bb)


def share_deals[Result](
    play_share: Callable[[Iterator[tuple[int, NLHEState]]], Result],
    tables: TableBatch,
    *,
    seed: int,
    workers: int,
) -> list[Result]:
    """Deal every table and share the numbered deals between workers. All stop if one fails."""
    deals = list(enumerate(deal_tables(np.random.default_rng([seed, 0, 1]), tables)))
    failed = Event()

    def until_failure(first: int) -> Iterator[tuple[int, NLHEState]]:
        for deal in deals[first::workers]:
            if failed.is_set():
                return
            yield deal

    def work(first: int) -> Result:
        try:
            return play_share(until_failure(first))
        except BaseException:
            failed.set()
            raise

    with ThreadPoolExecutor(workers) as pool:
        return list(pool.map(work, range(workers)))


def play_engine_match(
    start_challenger: Callable[[], Challenger],
    start_baseline: StartEngine,
    tables: TableBatch,
    *,
    seed: int,
    workers: int,
) -> EngineMatch:
    """Play every table, with a challenger and a baseline for each worker."""

    def play_share(deals: Iterator[tuple[int, NLHEState]]) -> EngineMatch:
        with start_challenger() as challenger, start_baseline() as baseline:
            hands = [
                hand
                for deal, dealt in deals
                for hand in play_deal(deal, dealt, challenger, baseline, seed)
            ]
            return EngineMatch(hands, challenger.decisions)

    shares = share_deals(play_share, tables, seed=seed, workers=workers)
    hands = sorted(chain(*(share.hands for share in shares)), key=lambda hand: hand.deal)
    decisions = sum((share.challenger_decisions for share in shares), Counter())
    return EngineMatch(hands, decisions)
