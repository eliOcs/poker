"""Random tables of two to nine players: who sits where, with how many chips."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass, fields

import numpy as np

from .icm import PrizeStakes
from .nlhe6max import deal_hand
from .nlhe6max_state import BIG_BLIND, FULL_RING_SEATS, NUM_SEATS, NLHEState

_STANDARD_STACK_BB = 100.0
_STACK_STEP = BIG_BLIND // 2
MAX_PAID_PLACES = 8
MAX_OTHER_PLAYERS = 64


@dataclass(frozen=True, slots=True)
class TableBatch:
    """Tables with six seats, or nine if they have more than six players.

    `stacks` has a column for each of nine seats; empty and missing seats have no chips.
    `prizes` holds each place's share of a tournament's prize pool and `others` the stacks at its
    other tables, both padded with zeros. Cash games have no prizes. Tables with the same `seeds`
    are dealt the same cards by the native engine.
    """

    num_seats: np.ndarray
    buttons: np.ndarray
    stacks: np.ndarray
    prizes: np.ndarray
    others: np.ndarray
    seeds: np.ndarray

    def __len__(self) -> int:
        return len(self.num_seats)

    def most_to_lose_bb(self, tables: np.ndarray, seats: np.ndarray) -> np.ndarray:
        """How many big blinds each seat could lose or win against its deepest opponent."""
        own = self.stacks[tables, seats]
        others = self.stacks[tables]
        others[np.arange(len(others)), seats] = 0
        return np.minimum(own, others.max(axis=1)) / BIG_BLIND

    def take(self, rows: np.ndarray) -> TableBatch:
        return TableBatch(*(getattr(self, field.name)[rows] for field in fields(self)))


def _sample_stacks(
    rng: np.random.Generator, count: int, min_stack_bb: float, max_stack_bb: float
) -> np.ndarray:
    """Mix tables where all have the standard stack, all have the same one, or each their own."""
    log_range = np.log([min_stack_bb, max_stack_bb])
    kind = rng.random(count)
    depth_bb = np.exp(rng.uniform(*log_range, size=(count, FULL_RING_SEATS)))
    same_depth = kind < 0.50
    depth_bb[same_depth] = depth_bb[same_depth, :1]
    if min_stack_bb <= _STANDARD_STACK_BB <= max_stack_bb:
        depth_bb[kind < 0.25] = _STANDARD_STACK_BB
    chips = np.rint(depth_bb * BIG_BLIND / _STACK_STEP).astype(np.int32) * _STACK_STEP
    lowest = int(np.ceil(min_stack_bb * BIG_BLIND))
    return chips.clip(lowest, max(lowest, int(max_stack_bb * BIG_BLIND)))


def _sample_prizes(rng: np.random.Generator, count: int) -> np.ndarray:
    """Pay one to eight places, each a fixed fraction of the place above it."""
    places = rng.integers(1, MAX_PAID_PLACES + 1, size=(count, 1))
    fraction = rng.uniform(0.4, 0.95, size=(count, 1))
    place = np.arange(MAX_PAID_PLACES)
    prizes = np.where(place < places, fraction**place, 0.0)
    return prizes / prizes.sum(axis=1, keepdims=True)


def _sample_other_tables(
    rng: np.random.Generator, count: int, stack_range_bb: tuple[float, float]
) -> np.ndarray:
    """Give half of the tournaments no other table, and the rest up to 64 players elsewhere."""
    players = np.exp(rng.uniform(0.0, np.log(MAX_OTHER_PLAYERS), size=(count, 1)))
    players[rng.random(count) < 0.5] = 0.0
    depth_bb = np.exp(rng.uniform(*np.log(stack_range_bb), size=(count, MAX_OTHER_PLAYERS)))
    return np.where(np.arange(MAX_OTHER_PLAYERS) < players, np.rint(depth_bb * BIG_BLIND), 0.0)


def sample_tables(
    rng: np.random.Generator,
    count: int,
    *,
    players: tuple[int, int],
    stack_range_bb: tuple[float, float],
    tournament_share: float = 0.0,
) -> TableBatch:
    """Sample tables whose player counts are equally likely, always with a player on the button."""
    fewest, most = players
    if not 2 <= fewest <= most <= FULL_RING_SEATS:
        raise ValueError(f"Tables seat 2 to {FULL_RING_SEATS} players, got {fewest} to {most}")
    if not 0.0 <= tournament_share <= 1.0:
        raise ValueError(f"tournament_share must be in [0, 1], got {tournament_share}")
    num_players = rng.integers(fewest, most + 1, size=count)
    num_seats = np.where(num_players <= NUM_SEATS, NUM_SEATS, FULL_RING_SEATS)
    buttons = rng.integers(0, num_seats)
    from_button = (np.arange(FULL_RING_SEATS) - buttons[:, None]) % num_seats[:, None]
    exists = np.arange(FULL_RING_SEATS) < num_seats[:, None]
    priority = np.where(from_button == 0, -1.0, rng.random(from_button.shape))
    priority[~exists] = np.inf
    seated = priority.argsort(axis=1).argsort(axis=1) < num_players[:, None]
    stacks = np.where(seated, _sample_stacks(rng, count, *stack_range_bb), 0)
    cash = rng.random((count, 1)) >= tournament_share
    prizes = np.where(cash, 0.0, _sample_prizes(rng, count))
    others = np.where(cash, 0.0, _sample_other_tables(rng, count, stack_range_bb))
    return TableBatch(
        num_seats.astype(np.int32),
        buttons.astype(np.int32),
        stacks.astype(np.int32),
        prizes,
        others.astype(np.int32),
        rng.integers(1 << 63, size=count, dtype=np.uint64),
    )


def _stakes(prizes: np.ndarray, others: np.ndarray, stacks: list[int]) -> PrizeStakes | None:
    if not prizes.any():
        return None
    return PrizeStakes(prizes, others[others > 0], np.array(stacks, dtype=np.float64))


def interleave_tables(batches: Sequence[TableBatch]) -> TableBatch:
    """Join batches of the same length so that they take turns: a table of each, then the next."""
    joined = TableBatch(
        *(np.concatenate([getattr(b, f.name) for b in batches]) for f in fields(TableBatch))
    )
    return joined.take(np.arange(len(joined)).reshape(len(batches), -1).T.ravel())


def deal_tables(rng: np.random.Generator, tables: TableBatch) -> Iterator[NLHEState]:
    """Deal one hand at each table."""
    for num_seats, button, all_stacks, prizes, others in zip(
        tables.num_seats.tolist(),
        tables.buttons.tolist(),
        tables.stacks.tolist(),
        tables.prizes,
        tables.others,
        strict=True,
    ):
        stacks = all_stacks[:num_seats]
        cards = rng.choice(52, size=2 * num_seats + 5, replace=False).tolist()
        hole = list(zip(cards[5::2], cards[6::2], strict=True))
        board = (cards[0], cards[1], cards[2], cards[3], cards[4])
        hand = deal_hand(button=button, stacks=stacks, hole=hole, board=board)
        hand.stakes = _stakes(prizes, others, stacks)
        yield hand
