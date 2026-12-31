"""What the small blind gains by raising hands it would fold, when everyone else plays like us."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass

import numpy as np

from deepcfr.engine_match import MixingPlayer
from deepcfr.games.nlhe6max import apply_concrete_action
from deepcfr.games.nlhe6max_state import BIG_BLIND, FOLD_ACTION, NLHEState, RaiseAction
from deepcfr.preflop_classes import HAND_CLASSES, deal_classes, first_decision, play_every_class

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


def _fold_chances(engine: MixingPlayer, hand: NLHEState) -> np.ndarray:
    """How often the player to act folds each class of hand."""
    chances = play_every_class(engine, hand)
    return chances.get(FOLD_ACTION, np.zeros(HAND_CLASSES))


def _weigh_deals(
    folds: np.ndarray, deals: int, rng: np.random.Generator
) -> Iterator[tuple[float, float]]:
    """Average chance that all but the big blind fold, and that the big blind then folds too."""
    players = len(folds)
    for _ in range(max(2, deals // _DEALS_AT_ONCE)):
        chances = folds[np.arange(players), deal_classes(players, _DEALS_AT_ONCE, rng)]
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
    hand, folds = first_decision([stack_bb] * players), []
    while hand.acting_seat != hand.sb_seat:
        folds.append(_fold_chances(engine, hand))
        hand = apply_concrete_action(hand, FOLD_ACTION)
    folds.append(_fold_chances(engine, hand))
    raised = apply_concrete_action(hand, RaiseAction(to=round(raise_bb * BIG_BLIND)))
    folds.append(_fold_chances(engine, raised))

    batches = _weigh_deals(np.array(folds), deals, np.random.default_rng(seed))
    reached, stolen = np.array(list(batches)).T
    ratios = stolen / reached
    return Steal(
        big_blind_folds=float(stolen.sum() / reached.sum()),
        ci95=1.96 * float(ratios.std(ddof=1)) / len(ratios) ** 0.5,
        chance=float(reached.mean()),
        players=players,
        raise_bb=raise_bb,
    )
