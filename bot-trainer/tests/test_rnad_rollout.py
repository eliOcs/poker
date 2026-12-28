from dataclasses import replace

import numpy as np
import pytest
from rnad_rollout_mirror import KL_ETA, RolloutMirror

from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.games.tables import TableBatch, sample_tables
from deepcfr.native.rnad_rollout import run_native_rnad_rollout, take_trajectories


def _call_or_open(masks: np.ndarray) -> np.ndarray:
    return np.where(masks[:, 1], 1, 2)


def _full_stack_tables(count: int, players: int) -> TableBatch:
    rng = np.random.default_rng(5)
    return sample_tables(rng, count, players=(players,) * 2, stack_range_bb=(100.0, 100.0))


@pytest.mark.parametrize(("tournament_share", "fold_weight"), [(0.0, 0.1), (1.0, 1.5)])
def test_rnad_rollout_matches_python_infosets_and_rewards(
    tournament_share: float, fold_weight: float
) -> None:
    tables = sample_tables(
        np.random.default_rng(5),
        400,
        players=(2, 9),
        stack_range_bb=(2.0, 200.0),
        tournament_share=tournament_share,
    )
    mirror = RolloutMirror(tables, fold_weight)
    batch = run_native_rnad_rollout(mirror.infer, tables, eta=KL_ETA)
    assert {np.count_nonzero(st.initial_stacks) for st in mirror.hands} == set(range(2, 10))
    assert max(len(st.history) for st in mirror.hands) > 32 or tournament_share
    for name, column in zip(batch.__slots__, zip(*mirror.plies, strict=True), strict=False):
        expected = np.concatenate(column)[batch.behav_log_p.astype(int)]
        np.testing.assert_array_equal(getattr(batch, name), expected)
    ends = batch.traj_lengths.cumsum() - 1
    owners = batch.reg_log_p[ends].astype(int)
    np.testing.assert_array_equal(batch.reg_log_p, np.repeat(owners, batch.traj_lengths))
    assert len(np.unique(owners)) == len(owners)
    np.testing.assert_array_equal(batch.deciders // 9, owners // 9)
    mirror.check_rewards(batch)


@pytest.mark.parametrize(
    ("players", "preflop", "river"),
    [(2, [0.0, 1.0], 0.5), (6, [0.1, 0.1, 0.7, 0.7, 0.7, 0.7], 1.5)],
)
def test_rnad_rollout_credits_opponents_kl(
    players: int, preflop: list[float], river: float
) -> None:
    batch = run_native_rnad_rollout(
        lambda *views: (_call_or_open(views[4]), [-7], [1], [0]),
        _full_stack_tables(20, players),
        eta=0.5,
    )
    rewards = batch.rewards.reshape(20, len(preflop), 4)
    np.testing.assert_allclose(np.sort(rewards[:, :, 0]), [preflop] * 20, atol=1e-6)
    np.testing.assert_allclose(rewards[:, :, 1:3], 0.5, atol=1e-6)
    np.testing.assert_allclose(rewards[:, :, 3].sum(axis=1), river, atol=1e-5)
    assert float(rewards[:, :, 3].max()) >= 1.0 and float(rewards[:, :, 3].min()) <= -0.5


def test_trajectories_keep_their_steps_and_their_seat_when_picked_out() -> None:
    tables = _full_stack_tables(30, 6)
    batch = run_native_rnad_rollout(
        # The behavior log-prob identifies the hand and seat that acted.
        lambda *views: (_call_or_open(views[4]), views[5], [0], [0]),
        tables,
        eta=0.5,
    )
    np.testing.assert_array_equal(batch.behav_log_p, np.repeat(batch.deciders, batch.traj_lengths))
    hands, seats = np.divmod(batch.deciders, 9)
    assert (tables.stacks[hands, seats] > 0).all()
    picked = take_trajectories(batch, np.array([7, 2, 11]))
    np.testing.assert_array_equal(picked.deciders, batch.deciders[[7, 2, 11]])
    np.testing.assert_array_equal(
        picked.behav_log_p, np.repeat(picked.deciders, picked.traj_lengths)
    )
    starts = batch.traj_lengths.cumsum() - batch.traj_lengths
    second = slice(starts[2], starts[2] + batch.traj_lengths[2])
    np.testing.assert_array_equal(
        picked.card_ids[picked.traj_lengths[0] :][: picked.traj_lengths[1]], batch.card_ids[second]
    )


@pytest.mark.parametrize(("hands", "error"), [(0, "rollout failed"), (4, "illegal action")])
def test_rnad_rollout_rejects_invalid_params_and_open_limps(hands: int, error: str) -> None:
    with pytest.raises((RuntimeError, ValueError), match=error):
        run_native_rnad_rollout(
            lambda *views: ([1] * len(views[0]), [1], [1], [0]),
            _full_stack_tables(hands, 6),
            eta=0.5,
        )


def test_all_in_rewards_are_the_prize_money_gained_not_the_chips() -> None:
    chips = _full_stack_tables(50, 3)
    batch = run_native_rnad_rollout(
        lambda *views: (NUM_ACTIONS - 1 - views[4][:, ::-1].argmax(axis=1), *[[0]] * 3),
        replace(chips, prizes=np.tile(np.array([0.7, 0.3] + [0.0] * 6), (50, 1))),
        eta=0.5,
    )
    starts = batch.traj_lengths.cumsum() - batch.traj_lengths
    rewards = np.add.reduceat(batch.rewards, starts).reshape(50, 3)
    np.testing.assert_allclose(rewards.sum(axis=1), 0.0, atol=1e-2)
    # Winning all 300 BB is worth 0.7 of them; second place pays 90 BB, third nothing.
    assert 60.0 < rewards.max() <= 110.0 and -100.0 <= rewards.min() < -70.0
