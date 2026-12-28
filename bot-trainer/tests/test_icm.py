import numpy as np
import pytest

from deepcfr.games.icm import PrizeStakes, icm_equities, prize_pressure, prize_values


def _enumerated_equities(stacks: list[float], prizes: list[float]) -> np.ndarray:
    equities = np.zeros(len(stacks))
    if not prizes:
        return equities
    for winner, stack in enumerate(stacks):
        chance = stack / sum(stacks)
        rest = [i for i in range(len(stacks)) if i != winner]
        equities[winner] += chance * prizes[0]
        equities[rest] += chance * _enumerated_equities([stacks[i] for i in rest], prizes[1:])
    return equities


@pytest.mark.parametrize(
    ("stacks", "prizes"),
    [
        ([50.0, 30.0, 20.0], [0.5, 0.3, 0.2]),
        ([10.0, 10.0, 10.0, 970.0], [0.7, 0.3]),
        ([2.0, 200.0, 35.0, 80.0, 15.0, 60.0], [0.7, 0.2, 0.1]),
        ([1.0, 5000.0, 40.0, 300.0, 9.0, 60.0, 700.0], [0.55, 0.25, 0.12, 0.08]),
    ],
)
def test_equities_match_enumerating_every_finishing_order(
    stacks: list[float], prizes: list[float]
) -> None:
    got = icm_equities(np.array(stacks), np.array(prizes))
    np.testing.assert_allclose(got, _enumerated_equities(stacks, prizes), atol=1e-6)


def test_a_large_field_shares_the_whole_prize_pool() -> None:
    stacks = np.random.default_rng(0).uniform(2.0, 200.0, size=500)
    equities = icm_equities(stacks, np.array([0.38, 0.23, 0.14, 0.09, 0.06, 0.04, 0.03, 0.03]))
    assert equities.sum() == pytest.approx(1.0, abs=1e-6)
    assert (np.diff(equities[np.argsort(stacks)]) > 0).all()


def _stakes(
    prizes: list[float], stacks: list[float], others: list[float] | None = None
) -> PrizeStakes:
    return PrizeStakes(np.array(prizes), np.array(others or []), np.array(stacks))


@pytest.mark.parametrize(
    ("stacks", "prizes"), [([500.0, 0.0, 1500.0], [0.7, 0.2, 0.1]), ([100.0, 700.0, 50.0], [1.0])]
)
def test_chips_are_worth_their_face_value_when_only_first_place_is_open(
    stacks: list[float], prizes: list[float]
) -> None:
    stakes = _stakes(prizes, stacks)
    np.testing.assert_allclose(prize_values(stakes, stakes.stacks), stacks, rtol=1e-4)
    np.testing.assert_allclose(prize_pressure(stakes), 0.0, atol=1e-4)


def test_players_who_bust_together_finish_in_the_order_of_their_stacks() -> None:
    stakes = _stakes([0.7, 0.2, 0.1], [100.0, 300.0, 600.0])
    # Third place is certain to be paid 0.1, leaving 0.6 and 0.1 of 0.7 to play for.
    values = prize_values(stakes, np.array([0.0, 0.0, 1000.0]))
    np.testing.assert_allclose(values, [0.0, 1000 / 7, 6000 / 7], rtol=1e-4)


def test_busting_costs_more_than_doubling_wins_on_the_bubble() -> None:
    loss, gain = np.exp(prize_pressure(_stakes([0.5, 0.3, 0.2], [1000.0] * 4))[0])
    assert loss == pytest.approx(1.0, abs=1e-4) and 0.4 < gain < 0.75


def test_a_far_away_bubble_adds_little_pressure() -> None:
    prizes = [0.38, 0.23, 0.14, 0.09, 0.06, 0.04, 0.03, 0.03]
    pressure = prize_pressure(_stakes(prizes, [5000.0] * 6, others=[5000.0] * 54))
    assert np.abs(pressure[:, 0]).max() < 1e-3 and -0.2 < pressure[0, 1] < 0
