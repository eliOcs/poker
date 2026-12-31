"""Tests for taking luck out of the results of a match."""

from __future__ import annotations

from collections.abc import Iterator

import numpy as np
import pytest

from deepcfr.games.cards import CardId
from deepcfr.games.nlhe6max import apply_concrete_action, deal_hand
from deepcfr.games.nlhe6max_state import (
    CALL_ACTION,
    FOLD_ACTION,
    ConcreteAction,
    NLHEState,
    RaiseAction,
    TerminalPhase,
)
from deepcfr.luck import Ranks, action_luck, rank_possible_boards

BUTTON = 0
ACES = (CardId(48), CardId(49))
KINGS = (CardId(44), CardId(45))
FLOP_AND_TURN = [CardId(1), CardId(6), CardId(20), CardId(31)]
SHOVE = RaiseAction(to=900)

# The chance that a hand happens, what every seat wins in it, and how much of that was luck.
Outcome = tuple[float, np.ndarray, np.ndarray]


def _turns_with_every_river() -> Iterator[tuple[NLHEState, Ranks]]:
    known = {*ACES, *KINGS, *FLOP_AND_TURN}
    for river in (CardId(card) for card in range(52) if card not in known):
        flop1, flop2, flop3, turn = FLOP_AND_TURN
        hand = deal_hand(
            button=BUTTON,
            stacks=[1000, 1000],
            hole=[ACES, KINGS],
            board=(flop1, flop2, flop3, turn, river),
        )
        ranks = rank_possible_boards(hand, np.random.default_rng(0))
        for _ in range(4):  # both players check until the turn
            apply_concrete_action(hand, CALL_ACTION, in_place=True)
        assert hand.street == 2
        yield hand, ranks


def _mix(hand: NLHEState) -> dict[ConcreteAction, float]:
    if hand.current_bet > 0:
        return {FOLD_ACTION: 0.3, CALL_ACTION: 0.7}
    return {CALL_ACTION: 0.6, SHOVE: 0.4}


def _every_outcome(hand: NLHEState, ranks: Ranks, chance: float, luck: np.ndarray) -> list[Outcome]:
    if isinstance(hand.phase, TerminalPhase):
        return [(chance, np.array(hand.phase.payoffs), luck)]
    probs = list(_mix(hand).values())
    after = [apply_concrete_action(hand, action) for action in _mix(hand)]
    return [
        outcome
        for chosen, prob in enumerate(probs)
        for outcome in _every_outcome(
            after[chosen],
            ranks,
            chance * prob,
            luck + action_luck(ranks, hand.street, after, probs, chosen),
        )
    ]


def test_luck_averages_zero_over_every_card_and_action() -> None:
    outcomes = [
        outcome
        for hand, ranks in _turns_with_every_river()
        for outcome in _every_outcome(hand, ranks, 1 / 44, np.zeros(2))
    ]

    chances = np.array([chance for chance, _, _ in outcomes])
    won, luck = (np.array([outcome[i] for outcome in outcomes])[:, BUTTON] for i in (1, 2))

    assert chances.sum() == pytest.approx(1.0)
    assert chances @ luck == pytest.approx(0.0, abs=1e-6)
    assert chances @ (won - luck - chances @ won) ** 2 < 0.5 * chances @ (won - chances @ won) ** 2


def test_an_all_in_scores_its_chance_to_win_whatever_card_comes() -> None:
    results = []
    for hand, ranks in _turns_with_every_river():
        shoved = apply_concrete_action(hand, SHOVE)
        called = apply_concrete_action(shoved, CALL_ACTION)
        assert isinstance(called.phase, TerminalPhase)
        luck = action_luck(ranks, hand.street, [called], [1.0], 0)
        results.append((called.phase.payoffs[BUTTON], called.phase.payoffs[BUTTON] - luck[BUTTON]))

    won, adjusted = np.array(results).T
    assert set(won.tolist()) == {-1000.0, 1000.0}
    assert adjusted == pytest.approx(np.full(44, won.mean()))
