"""How an engine plays every class of starting hand before the flop."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import replace
from itertools import combinations

import numpy as np

from deepcfr.engine_match import MixingPlayer
from deepcfr.games.cards import CardId
from deepcfr.games.nlhe6max import deal_hand
from deepcfr.games.nlhe6max_state import (
    BIG_BLIND,
    FULL_RING_SEATS,
    NUM_SEATS,
    ConcreteAction,
    NLHEState,
)
from deepcfr.games.preflop_equity import preflop_hand_index

HAND_CLASSES = 169


def _class_table() -> tuple[np.ndarray, list[tuple[CardId, CardId]]]:
    """The class [52, 52] of every two cards, and two cards of every class."""
    classes = np.zeros((52, 52), dtype=np.int64)
    example = [(CardId(0), CardId(0))] * HAND_CLASSES
    for low, high in combinations(map(CardId, range(52)), 2):
        kind = preflop_hand_index((low, high))
        classes[low, high] = classes[high, low] = kind
        example[kind] = (low, high)
    return classes, example


_CLASS_OF_CARDS, _EXAMPLE_HANDS = _class_table()


def first_decision(stacks_bb: Sequence[float]) -> NLHEState:
    """A new hand, with stacks in seat order from the button. Its cards mean nothing."""
    seats = NUM_SEATS if len(stacks_bb) <= NUM_SEATS else FULL_RING_SEATS
    deck = [CardId(card) for card in range(2 * seats + 5)]
    stacks = [round(stack * BIG_BLIND) for stack in stacks_bb]
    return deal_hand(
        button=0,
        stacks=stacks + [0] * (seats - len(stacks)),
        hole=list(zip(deck[5::2], deck[6::2], strict=True)),
        board=(deck[0], deck[1], deck[2], deck[3], deck[4]),
    )


def play_every_class(engine: MixingPlayer, hand: NLHEState) -> dict[ConcreteAction, np.ndarray]:
    """How often the player to act takes each action, for each class of hand."""
    chances: dict[ConcreteAction, np.ndarray] = {}
    for kind, cards in enumerate(_EXAMPLE_HANDS):
        hole = [
            cards if seat == hand.acting_seat else other for seat, other in enumerate(hand.hole)
        ]
        for choice in engine.query_strategy(replace(hand, hole=hole)):
            chances.setdefault(choice.action, np.zeros(HAND_CLASSES))[kind] += choice.p
    return chances


def deal_classes(players: int, deals: int, rng: np.random.Generator) -> np.ndarray:
    """The class of hand [deals, players] that every player gets from one deck."""
    cards = rng.random((deals, 52)).argsort(axis=1)[:, : 2 * players]
    return _CLASS_OF_CARDS[cards[:, ::2], cards[:, 1::2]]
