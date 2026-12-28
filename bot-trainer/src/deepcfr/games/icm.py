"""Prize equity of tournament stacks under the Independent Chip Model (Malmuth-Harville)."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

# ICM's finishing order is the order in which exponential clocks ring whose rates are the
# stacks. Each player's equity is then one integral over the time their clock rings, which
# stays cheap for fields where enumerating the finishing orders is hopeless.
_NODES = 64
_EARLIEST = 1e-5
_LATEST = 30.0


@dataclass(frozen=True, slots=True, eq=False)
class PrizeStakes:
    """What a hand is played for in a tournament.

    `prizes` start at first place, `others` are the stacks at other tables, and `stacks` those
    at this table when the hand is dealt, with zeros for empty seats.
    """

    prizes: np.ndarray
    others: np.ndarray
    stacks: np.ndarray


def icm_equities(stacks: np.ndarray, prizes: np.ndarray) -> np.ndarray:
    """Expected prize of every player, all of whom must have at least one chip."""
    stacks = np.asarray(stacks, dtype=np.float64)
    prizes = np.asarray(prizes, dtype=np.float64)[: len(stacks)]
    log_times = np.linspace(np.log(_EARLIEST / stacks.sum()), np.log(_LATEST), _NODES)
    rung = -np.expm1(-stacks[:, None] * np.exp(log_times))
    prize_after_later_players = [np.repeat(prizes[:, None], _NODES, axis=1)]
    for row in rung[:0:-1]:
        later = prize_after_later_players[-1]
        one_more_ahead = np.concatenate([later[1:], np.zeros((1, _NODES))])
        prize_after_later_players.append(later + row * (one_more_ahead - later))
    ahead = np.zeros((len(prizes), _NODES))
    ahead[0] = 1.0
    equities = prizes[0] * rung[:, 0]
    density = stacks[:, None] * np.exp(log_times) * (1.0 - rung)
    for player, prize in enumerate(reversed(prize_after_later_players)):
        expected_prize = (ahead * prize).sum(axis=0)
        equities[player] += np.trapezoid(density[player] * expected_prize, log_times)
        ahead[1:] += rung[player] * (ahead[:-1] - ahead[1:])
        ahead[0] *= 1.0 - rung[player]
    return equities


def _prizes_still_open(stakes: PrizeStakes, players: int) -> np.ndarray:
    """What each place adds to the prize that every remaining player is already sure of."""
    prizes = np.zeros(players)
    prizes[: len(stakes.prizes)] = stakes.prizes[:players]
    return prizes - prizes[-1]


def prize_values(stakes: PrizeStakes, after: np.ndarray) -> np.ndarray:
    """Value of the stacks `after` the hand, in chips worth an average share of the open prizes.

    Players who bust together finish in the order of the stacks they started the hand with.
    """
    before = stakes.stacks
    players = int(np.count_nonzero(before)) + len(stakes.others)
    prizes = _prizes_still_open(stakes, players)
    seated = np.flatnonzero(after)
    remaining = np.concatenate([after[seated], stakes.others])
    values = np.zeros(len(before))
    values[seated] = icm_equities(remaining, prizes)[: len(seated)]
    busted = np.flatnonzero((after == 0) & (before > 0))
    busted = busted[np.argsort(-before[busted], kind="stable")]
    values[busted] = prizes[len(remaining) : len(remaining) + len(busted)]
    return values * (remaining.sum() / prizes.sum())


def prize_pressure(stakes: PrizeStakes) -> np.ndarray:
    """Log value per chip that each seat loses by busting and gains by doubling up.

    Both are zero where chips are worth their face value, as in cash games and heads-up.
    """
    stacks = stakes.stacks
    pressure = np.zeros((len(stacks), 2))
    values = prize_values(stakes, stacks)
    for seat in np.flatnonzero(stacks):
        tablemates = stacks.sum() - stacks[seat]
        won = min(stacks[seat], tablemates / 2)
        after = stacks * (1.0 - won / tablemates)
        after[seat] = stacks[seat] + won
        gain = prize_values(stakes, after)[seat] - values[seat]
        pressure[seat] = np.log(values[seat] / stacks[seat]), np.log(gain / won)
    return pressure
