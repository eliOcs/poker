"""Tests for copying an engine's play into a network."""

from collections import Counter
from typing import Self

import numpy as np
import pytest
import torch

from deepcfr.arena import EngineChoice
from deepcfr.engine_copy import RecordedPlay, compare_play, menu_probs, record_play
from deepcfr.games.abstraction import ACT_CHECK_CALL, ACT_FOLD
from deepcfr.games.nlhe6max_state import CALL_ACTION, FOLD_ACTION, NLHEState, RaiseAction
from deepcfr.games.tables import deal_tables, sample_tables
from deepcfr.rnad import ActionSequenceTransformer, NLHERNaDConfig, distill_recorded_play

CPU = torch.device("cpu")


class _FoldsToBets:
    """An engine that searches flops, folds to every bet and never bets itself."""

    def __init__(self) -> None:
        self.decisions: Counter[tuple[int, str]] = Counter()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_exc: object) -> None:
        pass

    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        self.decisions[state.street, "search" if state.street == 1 else "blueprint"] += 1
        facing_bet = state.current_bet > state.street_bets[state.acting_seat]
        return [EngineChoice(FOLD_ACTION if facing_bet else CALL_ACTION, p=1.0)]


def _record(deals: int, seed: int) -> RecordedPlay:
    tables = sample_tables(
        np.random.default_rng(seed), deals, players=(3, 3), stack_range_bb=(50.0, 100.0)
    )
    return record_play(_FoldsToBets, tables, seed=seed, workers=2)


def test_bets_of_any_size_count_as_the_closest_one_on_the_menu() -> None:
    tables = sample_tables(
        np.random.default_rng(1), 1, players=(3, 3), stack_range_bb=(100.0, 100.0)
    )
    hand = next(deal_tables(np.random.default_rng(1), tables))
    legal = hand.legal_actions()
    smallest, *_others, largest = legal.raises()

    probs = menu_probs(
        [
            EngineChoice(FOLD_ACTION, p=0.4),
            EngineChoice(CALL_ACTION, p=0.3),
            EngineChoice(RaiseAction(to=smallest.raise_to + 10), p=0.2),
            EngineChoice(RaiseAction(to=largest.raise_to - 10), p=0.1),
        ],
        legal,
    )

    expected = {ACT_FOLD: 0.4, ACT_CHECK_CALL: 0.3, smallest.action_id: 0.2, largest.action_id: 0.1}
    assert {a: pytest.approx(p) for a, p in enumerate(probs.tolist()) if p} == expected


def test_the_engine_is_recorded_answering_bets_that_it_never_makes() -> None:
    play = _record(40, seed=2)

    assert (play.probs.argmax(axis=1) == ACT_FOLD).any()
    assert set(play.probs.argmax(axis=1)) == {ACT_FOLD, ACT_CHECK_CALL}
    np.testing.assert_array_equal(play.searched, play.street == 1)
    assert set(play.deal) == set(range(40))


def test_a_copy_learns_to_play_like_the_engine_on_new_deals() -> None:
    torch.manual_seed(0)
    start = ActionSequenceTransformer(d_model=32)
    config = NLHERNaDConfig(rounds=10, d_model=32, lr=2e-3, micro_batch_size=32)
    unseen = _record(40, seed=3)

    copied = distill_recorded_play(start, _record(200, seed=4).lessons(), config)

    before, after = (compare_play(net, unseen, device=CPU) for net in (start, copied))
    assert [found.kind for found in after] == [
        "preflop blueprint",
        "turn blueprint",
        "river blueprint",
        "flop search",
    ]
    assert sum(found.decisions for found in after) == len(unseen)
    assert min(found.share for found in before) > 0.3
    assert max(found.share for found in after) < 0.1
