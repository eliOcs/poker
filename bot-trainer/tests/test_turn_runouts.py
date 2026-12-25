"""Tests for turns and rivers that are played after several lines and boards at once."""

from __future__ import annotations

import numpy as np
import torch

from deepcfr.pbs import TURN_COMBOS, build_river_tree
from deepcfr.pbs.turn_runouts import deal_runouts, eval_runouts, learn_runouts, start_runouts

_BOARDS = np.array([[0, 5, 23, 44], [9, 14, 19, 51]], dtype=np.int32)
_SPRS = [1.0, 4.0]
_BETS, _RAISES = (0.75,), (1.0,)


def _play(boards4: np.ndarray, sprs: list[float], r0: torch.Tensor, r1: torch.Tensor) -> list:
    starts = torch.tensor(sprs)
    turn = build_river_tree(
        starts.repeat_interleave(len(boards4)),
        bet_fractions=_BETS,
        raise_fractions=_RAISES,
        max_raises=2,
    )
    runouts = deal_runouts(turn, boards4, starts, bet_fractions=_BETS, raise_fractions=_RAISES)
    learned = start_runouts(runouts)
    for t in range(1, 4):
        for player in (0, 1):
            learn_runouts(runouts, learned, (r0, r1), player, t)
    return [eval_runouts(runouts, learned, (r0, r1), player) for player in (0, 1)]


def test_boards_and_stacks_played_together_match_each_played_alone() -> None:
    rng = torch.Generator().manual_seed(3)
    r0, r1 = (torch.rand((4, TURN_COMBOS), generator=rng) / TURN_COMBOS for _ in range(2))
    together = _play(_BOARDS, _SPRS, r0, r1)
    for spot in range(4):
        spr, board4 = _SPRS[spot // 2], _BOARDS[[spot % 2]]
        alone = _play(board4, [spr], r0[[spot]], r1[[spot]])
        for player in (0, 1):
            torch.testing.assert_close(
                together[player][[spot]], alone[player], rtol=1e-3, atol=1e-4
            )
