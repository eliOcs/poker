"""What the small blind gains by raising hands it would fold, when everyone else plays like us."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, replace
from itertools import combinations

import numpy as np

from deepcfr.engine_match import MixingPlayer
from deepcfr.games.cards import CardId
from deepcfr.games.nlhe6max import apply_concrete_action, deal_hand
from deepcfr.games.nlhe6max_state import (
    BIG_BLIND,
    FOLD_ACTION,
    FULL_RING_SEATS,
    NUM_SEATS,
    FoldAction,
    NLHEState,
    RaiseAction,
)
from deepcfr.games.preflop_equity import preflop_hand_index

_HAND_CLASSES = 169
_DEALS_AT_ONCE = 100_000
_BLINDS_BB = 1.5
_SMALL_BLIND_BB = 0.5


@dataclass(frozen=True, slots=True)
class Steal:
    big_blind_folds: float
    ci95: float
    chance: float  # that a hand is folded to a small blind who would fold too
    players: int
    raise_bb: float

    @property
    def gain_bb(self) -> float:
        """Least average gain over folding, if the raiser gives up whenever it is not folded to."""
        risked = self.raise_bb - _SMALL_BLIND_BB
        return _BLINDS_BB * self.big_blind_folds - risked * (1.0 - self.big_blind_folds)

    @property
    def gain_bb_per_100(self) -> float:
        """Over all hands of one player, who is small blind once per round of the table."""
        return 100.0 * self.chance * self.gain_bb / self.players


def _first_hand(players: int, stack_bb: float) -> NLHEState:
    seats = NUM_SEATS if players <= NUM_SEATS else FULL_RING_SEATS
    deck = [CardId(card) for card in range(2 * seats + 5)]
    stacks = [round(stack_bb * BIG_BLIND)] * players + [0] * (seats - players)
    hole = list(zip(deck[5::2], deck[6::2], strict=True))
    return deal_hand(
        button=0, stacks=stacks, hole=hole, board=(deck[0], deck[1], deck[2], deck[3], deck[4])
    )


def _class_table() -> tuple[np.ndarray, list[tuple[CardId, CardId]]]:
    """The class [52, 52] of every two cards, and two cards of every class."""
    classes = np.zeros((52, 52), dtype=np.int64)
    example = [(CardId(0), CardId(0))] * _HAND_CLASSES
    for low, high in combinations(map(CardId, range(52)), 2):
        kind = preflop_hand_index((low, high))
        classes[low, high] = classes[high, low] = kind
        example[kind] = (low, high)
    return classes, example


def _fold_chances(
    engine: MixingPlayer, hand: NLHEState, example: list[tuple[CardId, CardId]]
) -> np.ndarray:
    """How often the player to act folds each class of hand."""

    def fold_chance(cards: tuple[CardId, CardId]) -> float:
        hole = [
            cards if seat == hand.acting_seat else other for seat, other in enumerate(hand.hole)
        ]
        strategy = engine.query_strategy(replace(hand, hole=hole))
        return sum(choice.p for choice in strategy if isinstance(choice.action, FoldAction))

    return np.array([fold_chance(cards) for cards in example])


def _weigh_deals(
    folds: np.ndarray, classes: np.ndarray, deals: int, rng: np.random.Generator
) -> Iterator[tuple[float, float]]:
    """Average chance that all but the big blind fold, and that the big blind then folds too."""
    players = len(folds)
    for _ in range(max(2, deals // _DEALS_AT_ONCE)):
        cards = rng.random((_DEALS_AT_ONCE, 52)).argsort(axis=1)[:, : 2 * players]
        held = classes[cards[:, ::2], cards[:, 1::2]]
        chances = folds[np.arange(players), held]
        reached = chances[:, :-1].prod(axis=1)
        yield float(reached.mean()), float((reached * chances[:, -1]).mean())


def measure_steal(
    engine: MixingPlayer,
    *,
    players: int,
    raise_bb: float,
    stack_bb: float,
    deals: int,
    seed: int,
) -> Steal:
    """Ask the engine about every hand at every decision, then deal whole tables."""
    classes, example = _class_table()
    hand, folds = _first_hand(players, stack_bb), []
    while hand.acting_seat != hand.sb_seat:
        folds.append(_fold_chances(engine, hand, example))
        hand = apply_concrete_action(hand, FOLD_ACTION)
    folds.append(_fold_chances(engine, hand, example))
    raised = apply_concrete_action(hand, RaiseAction(to=round(raise_bb * BIG_BLIND)))
    folds.append(_fold_chances(engine, raised, example))

    batches = _weigh_deals(np.array(folds), classes, deals, np.random.default_rng(seed))
    reached, stolen = np.array(list(batches)).T
    ratios = stolen / reached
    return Steal(
        big_blind_folds=float(stolen.sum() / reached.sum()),
        ci95=1.96 * float(ratios.std(ddof=1)) / len(ratios) ** 0.5,
        chance=float(reached.mean()),
        players=players,
        raise_bb=raise_bb,
    )
