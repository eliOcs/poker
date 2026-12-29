from dataclasses import replace

import numpy as np
import pytest

from deepcfr.games.nlhe6max_state import FoldedSeat
from deepcfr.games.tables import deal_tables, interleave_tables, sample_tables


def _stacks_bb(low: float, high: float) -> np.ndarray:
    rng = np.random.default_rng(0)
    return sample_tables(rng, 400, players=(9, 9), stack_range_bb=(low, high)).stacks / 100


@pytest.mark.parametrize("players", range(2, 10))
def test_tables_seat_the_button_and_leave_random_other_seats_empty(players: int) -> None:
    rng, num_seats = np.random.default_rng(players), 6 if players <= 6 else 9
    tables = sample_tables(rng, 100, players=(players, players), stack_range_bb=(20.0, 200.0))
    empty_offsets: set[int] = set()
    for st in deal_tables(rng, tables):
        empty = [s for s in range(num_seats) if st.seats[s] == FoldedSeat(0)]
        assert st.num_seats == num_seats and len(empty) == num_seats - players
        assert all((st.initial_stacks[s] == 0) == (s in empty) for s in range(num_seats))
        empty_offsets |= {(s - st.button) % num_seats for s in empty}
    assert empty_offsets == (set() if players == num_seats else set(range(1, num_seats)))


def test_every_player_count_in_the_range_is_equally_likely() -> None:
    tables = sample_tables(
        np.random.default_rng(0), 8000, players=(2, 9), stack_range_bb=(20.0, 200.0)
    )
    counts = np.bincount((tables.stacks > 0).sum(axis=1), minlength=10)
    assert counts[:2].tolist() == [0, 0] and (abs(counts[2:] - 1000) < 150).all()


@pytest.mark.parametrize("players", [(1, 6), (2, 10), (5, 4)])
def test_impossible_player_counts_are_rejected(players: tuple[int, int]) -> None:
    with pytest.raises(ValueError, match="Tables seat 2 to 9 players"):
        sample_tables(np.random.default_rng(0), 1, players=players, stack_range_bb=(20.0, 200.0))


@pytest.mark.parametrize("share", [-0.5, 50.0, float("nan")])
def test_tables_reject_a_tournament_share_that_is_not_a_share(share: float) -> None:
    with pytest.raises(ValueError, match="tournament_share must be in"):
        sample_tables(
            np.random.default_rng(0),
            1,
            players=(2, 6),
            stack_range_bb=(20.0, 200.0),
            tournament_share=share,
        )


def test_tables_mix_standard_equal_and_uneven_stacks_within_the_range() -> None:
    stacks = _stacks_bb(20.0, 200.0)
    equal = (stacks == stacks[:, :1]).all(axis=1)
    standard = (stacks == 100.0).all(axis=1)
    assert stacks.min() >= 20.0 and stacks.max() <= 200.0
    assert 0.18 < standard.mean() < 0.32 and 0.42 < equal.mean() < 0.58


def test_ranges_without_the_standard_stack_never_deal_it() -> None:
    stacks = _stacks_bb(2.0, 2.4)
    assert stacks.min() >= 2.0 and stacks.max() <= 2.4


def test_tournament_tables_play_for_falling_prizes_against_other_tables() -> None:
    rng = np.random.default_rng(0)
    tables = sample_tables(
        rng, 400, players=(2, 9), stack_range_bb=(5.0, 50.0), tournament_share=0.5
    )
    tournament = tables.prizes.any(axis=1)
    assert 150 < tournament.sum() < 250 and not tables.others[~tournament].any()
    prizes, others = tables.prizes[tournament], tables.others[tournament]
    np.testing.assert_allclose(prizes.sum(axis=1), 1.0)
    assert (np.diff(prizes, axis=1)[prizes[:, 1:] > 0] < 0).all()
    assert set(np.count_nonzero(prizes, axis=1)) == set(range(1, 9))
    seated = others[others > 0]
    assert 0.4 < (others[:, 0] == 0).mean() < 0.6 and 500 <= seated.min() <= seated.max() <= 5000
    for hand, prize, other in zip(
        deal_tables(rng, tables), tables.prizes, tables.others, strict=True
    ):
        assert (hand.stakes is None) == (not prize.any())
        if hand.stakes is not None:
            assert hand.stakes.stacks.tolist() == hand.initial_stacks
            assert len(hand.stakes.others) == np.count_nonzero(other)


def test_a_seat_risks_no_more_than_its_deepest_opponent_can_match() -> None:
    tables = sample_tables(np.random.default_rng(1), 2, players=(3, 3), stack_range_bb=(50, 50))
    stacks = np.zeros_like(tables.stacks)
    stacks[1, [0, 2, 5]] = [20_000, 1_000, 5_000]
    risks = replace(tables, stacks=stacks).most_to_lose_bb(np.array([1, 1, 1]), np.array([0, 2, 5]))
    assert risks.tolist() == [50.0, 10.0, 50.0]


def test_interleaved_batches_take_turns() -> None:
    small, large = (
        sample_tables(np.random.default_rng(3), 5, players=(n, n), stack_range_bb=(20.0, 50.0))
        for n in (2, 9)
    )
    joined = interleave_tables([small, large])
    np.testing.assert_array_equal((joined.stacks > 0).sum(axis=1), [2, 9] * 5)
    np.testing.assert_array_equal(joined.seeds[1::2], large.seeds)
