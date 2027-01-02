"""How the live Node search plays whole turns, for comparison with solvers on the same spots."""

from __future__ import annotations

import json
import subprocess
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .river_tree import RiverTree, build_river_tree, drop_illegal_actions
from .street_play import Tables
from .turn_features import TURN_COMBOS

Turn = tuple[np.ndarray, float, torch.Tensor, torch.Tensor]
_SCRIPT = Path(__file__).resolve().parents[4] / "scripts" / "play-turns.js"
_PLAY_TURNS = ("node", str(_SCRIPT))


def _turn_hands(board4: np.ndarray) -> list[tuple[int, int]]:
    live = np.setdiff1d(np.arange(52), board4).tolist()
    return [(a, b) for i, a in enumerate(live) for b in live[i + 1 :]]


def _amount(tree: RiverTree, nid: int) -> float:
    """What a player has put in on the turn once the pot ends at this node, in pots."""
    stakes = tree.nodes[nid].stakes
    assert stakes is not None
    return float(stakes[0]) - 0.5


def _faces_bet(tree: RiverTree, nid: int) -> bool:
    node = tree.nodes[nid]
    return node.kind == "decision" and tree.nodes[node.children[0]].kind == "fold"


def _name_action(tree: RiverTree, nid: int, child: int) -> str:
    if _faces_bet(tree, child):
        return f"bet {_amount(tree, tree.nodes[child].children[1]):.4f}"
    if not _faces_bet(tree, nid):
        return "check"
    return tree.nodes[child].kind.replace("showdown", "call")


def _name_decisions(tree: RiverTree, nid: int = 0, history: str = "") -> dict[int, str]:
    """Every decision's history of actions and amounts, which no other decision shares."""
    node = tree.nodes[nid]
    if node.kind != "decision":
        return {}
    names = {nid: history}
    for child in node.children:
        names |= _name_decisions(tree, child, f"{history}/{_name_action(tree, nid, child)}")
    return names


def _describe(
    tree: RiverTree, names: dict[int, str], spr: float, nid: int, paid: tuple[float, float]
) -> dict[str, Any]:
    """The tree in the form that the Node search walks over."""
    node = tree.nodes[nid]
    if node.kind == "fold":
        return {"kind": "fold", "arity": 2, "winner": node.actor, "contribs": paid}
    if node.kind == "showdown":
        called = _amount(tree, nid)
        end = {"contribs": (called, called), "effRemRatio": max(0.0, spr - called)}
        return {"kind": "showdown", "arity": 2, **end}
    children = []
    for child in node.children:
        after = list(paid)
        if _faces_bet(tree, child):
            after[node.actor] = _amount(tree, tree.nodes[child].children[1])
        children.append(_describe(tree, names, spr, child, (after[0], after[1])))
    player = {"player": node.actor, "history": names[nid]}
    return {"kind": "decision", **player, "children": children}


def _read_play(
    reply: dict[str, Any], tree: RiverTree, names: dict[int, str], hands: list[tuple[int, int]]
) -> Tables:
    """Node's play of each hand at each decision, in this tree's order of both."""
    row = {tuple(sorted(hand)): i for i, hand in enumerate(reply["hands"])}
    if row.keys() != set(hands):
        raise ValueError("The search played other hands")
    order = [row[hand] for hand in hands]
    played = {decision["history"]: decision for decision in reply["decisions"]}
    if played.keys() != set(names.values()):
        raise ValueError("The search played another betting tree")
    strategies = {}
    for nid, name in names.items():
        probs = torch.tensor(played[name]["probs"], dtype=torch.float32, device=tree.device)
        shape = (len(tree.nodes[nid].children), TURN_COMBOS)
        if played[name]["player"] != tree.nodes[nid].actor or probs.shape != shape:
            raise ValueError(f"The search played another decision at {name!r}")
        if not torch.allclose(probs.sum(dim=0), torch.ones(TURN_COMBOS, device=tree.device)):
            raise ValueError(f"The search's play does not add up at {name!r}")
        strategies[nid] = probs[:, order][None]
    return strategies


def play_live_turns(
    turns: Sequence[Turn],
    *,
    iters: int,
    device: torch.device | str = "cpu",
    command: Sequence[str] = _PLAY_TURNS,
) -> list[tuple[RiverTree, Tables]]:
    """Let the live search play turn spots with half-pot, pot and all-in bets, and pot raises."""
    asked, spots = [], []
    for board4, spr, r0, r1 in turns:
        tree = drop_illegal_actions(
            build_river_tree(torch.tensor([spr], device=device), max_raises=2)
        )
        names, hands = _name_decisions(tree), _turn_hands(board4)
        reaches = zip(*((r / r.sum()).tolist() for r in (r0, r1)), strict=True)
        held = [(*hand, *reach) for hand, reach in zip(hands, reaches, strict=True)]
        spot = {"board": board4.tolist(), "hands": held, "iters": iters}
        spot["tree"] = _describe(tree, names, spr, 0, (0.0, 0.0))
        spots.append(json.dumps(spot))
        asked.append((tree, names, hands))
    ran = subprocess.run(
        command, input="\n".join(spots), stdout=subprocess.PIPE, text=True, check=True
    )
    replies = ran.stdout.splitlines()
    return [
        (tree, _read_play(json.loads(reply), tree, names, hands))
        for reply, (tree, names, hands) in zip(replies, asked, strict=True)
    ]
