"""Random tables of two to nine players: who sits where, with how many chips."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass

import numpy as np

from .nlhe6max import deal_hand
from .nlhe6max_state import BIG_BLIND, FULL_RING_SEATS, NUM_SEATS, NLHEState

_STANDARD_STACK_BB = 100.0
_STACK_STEP = BIG_BLIND // 2


@dataclass(frozen=True, slots=True)
class TableBatch:
    """Tables with six seats, or nine if they have more than six players.

    `stacks` has a column for each of nine seats; empty and missing seats have no chips.
    """

    num_seats: np.ndarray
    buttons: np.ndarray
    stacks: np.ndarray

    def __len__(self) -> int:
        return len(self.num_seats)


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


def sample_tables(
    rng: np.random.Generator,
    count: int,
    *,
    players: tuple[int, int],
    stack_range_bb: tuple[float, float],
) -> TableBatch:
    """Sample tables whose player counts are equally likely, always with a player on the button."""
    fewest, most = players
    if not 2 <= fewest <= most <= FULL_RING_SEATS:
        raise ValueError(f"Tables seat 2 to {FULL_RING_SEATS} players, got {fewest} to {most}")
    num_players = rng.integers(fewest, most + 1, size=count)
    num_seats = np.where(num_players <= NUM_SEATS, NUM_SEATS, FULL_RING_SEATS)
    buttons = rng.integers(0, num_seats)
    from_button = (np.arange(FULL_RING_SEATS) - buttons[:, None]) % num_seats[:, None]
    exists = np.arange(FULL_RING_SEATS) < num_seats[:, None]
    priority = np.where(from_button == 0, -1.0, rng.random(from_button.shape))
    priority[~exists] = np.inf
    seated = priority.argsort(axis=1).argsort(axis=1) < num_players[:, None]
    stacks = np.where(seated, _sample_stacks(rng, count, *stack_range_bb), 0)
    return TableBatch(num_seats.astype(np.int32), buttons.astype(np.int32), stacks.astype(np.int32))


def deal_tables(rng: np.random.Generator, tables: TableBatch) -> Iterator[NLHEState]:
    """Deal one hand at each table."""
    for num_seats, button, stacks in zip(
        tables.num_seats.tolist(), tables.buttons.tolist(), tables.stacks.tolist(), strict=True
    ):
        cards = rng.choice(52, size=2 * num_seats + 5, replace=False).tolist()
        hole = list(zip(cards[5::2], cards[6::2], strict=True))
        board = (cards[0], cards[1], cards[2], cards[3], cards[4])
        yield deal_hand(button=button, stacks=stacks[:num_seats], hole=hole, board=board)
