"""The live Node search's turn play must reach the trainer with every hand and action in place."""

from __future__ import annotations

import sys

import numpy as np
import pytest
import torch

from deepcfr.games.cards import parse_card
from deepcfr.pbs import TURN_COMBOS, play_live_turns, turn_play_exploitability

BOARD = np.sort([parse_card(c) for c in ("As", "Ks", "Qs", "Js")]).astype(np.int32)
LIVE = [c for c in range(52) if c not in BOARD]
HANDS = [(a, b) for i, a in enumerate(LIVE) for b in LIVE[i + 1 :]]
EVEN = torch.ones(TURN_COMBOS)

# Answers in another order of hands and decisions, with whole numbers as Node writes them. Each
# hand always takes the action that the sum of its cards points to.
STAND_IN = """
import json, sys

def decisions(node):
    if node["kind"] == "decision":
        yield node
        for child in node["children"]:
            yield from decisions(child)

for line in sys.stdin:
    spot = json.loads(line)
    hands = [[b, a] for a, b, *_ in reversed(spot["hands"])]
    played = [
        dict(history=node["history"], player=node["player"], probs=[
            [int(sum(hand) % len(node["children"]) == a) for hand in hands]
            for a in range(len(node["children"]))
        ])
        for node in reversed(list(decisions(spot["tree"])))
    ]
    {change}
    print(json.dumps(dict(hands=hands, decisions=played)))
"""


def _stand_in(change: str = "pass") -> list[str]:
    return [sys.executable, "-c", STAND_IN.replace("{change}", change)]


def test_a_known_strategy_survives_the_trip_to_another_program_and_back() -> None:
    turns = [(BOARD, spr, EVEN, EVEN) for spr in (0.7, 6.0)]

    plays = play_live_turns(turns, iters=1, command=_stand_in())

    short, deep = (len(tree.decision_ids) for tree, _ in plays)
    assert short < deep
    for tree, strategies in plays:
        assert set(strategies) == set(tree.decision_ids)
        for node, probs in strategies.items():
            actions = len(tree.nodes[node].children)
            taken = torch.tensor([sum(hand) % actions for hand in HANDS])
            assert torch.equal(probs[0].argmax(dim=0), taken)


@pytest.mark.parametrize(
    ("change", "error"),
    [
        ("hands[0] = [0, 0]", "other hands"),
        ("played.pop()", "another betting tree"),
        ("played[0]['player'] ^= 1", "another decision"),
        ("played[0]['probs'].pop()", "another decision"),
        ("played[0]['probs'][0][0] += 0.5", "does not add up"),
    ],
)
def test_rejects_play_that_does_not_fit_the_spot(change: str, error: str) -> None:
    with pytest.raises(ValueError, match=error):
        play_live_turns([(BOARD, 2.0, EVEN, EVEN)], iters=1, command=_stand_in(change))


def test_the_live_search_calls_all_in_with_the_nuts_and_folds_air() -> None:
    nuts, air = (
        HANDS.index(tuple(sorted(map(parse_card, hand)))) for hand in (("Ts", "2c"), ("3d", "4h"))
    )
    spot = (BOARD, 3.0, EVEN, EVEN)

    [(tree, strategies)] = play_live_turns([spot], iters=16)

    all_in = tree.nodes[0].children[-1]
    fold, call = strategies[all_in][0]
    assert float(call[nuts]) > 0.99
    assert float(fold[air]) > 0.99
    assert turn_play_exploitability(*spot, tree, strategies, river_iters=40) < 0.2
