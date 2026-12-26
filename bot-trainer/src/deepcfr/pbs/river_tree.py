"""Batched heads-up river betting tree with per-subgame SPR masking."""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Literal

import torch

NEAR_ALL_IN_FRAC = 0.85


@dataclass(frozen=True, slots=True)
class RiverNode:
    """One decision or terminal node in a batched heads-up river tree."""

    kind: Literal["decision", "fold", "showdown"]
    actor: int  # 0/1 for decision; winner 0/1 for fold; -1 for showdown
    children: tuple[int, ...]
    legal: torch.Tensor | None  # bool [B, A]
    stakes: torch.Tensor | None  # float32 [B]


@dataclass(frozen=True, slots=True)
class RiverTree:
    """Static depth-ordered HU river tree parameterized over a batch of SPRs."""

    nodes: tuple[RiverNode, ...]
    decision_ids: tuple[int, ...]
    fold_ids: tuple[int, ...]
    showdown_ids: tuple[int, ...]
    batch_size: int
    device: torch.device


@dataclass(slots=True)
class _TreeBuilder:
    spr: torch.Tensor
    bet_fractions: tuple[float, ...]
    raise_fractions: tuple[float, ...]
    max_raises: int
    nodes: list[RiverNode]
    decision_ids: list[int]
    fold_ids: list[int]
    showdown_ids: list[int]

    def _add_terminal(
        self, kind: Literal["fold", "showdown"], actor: int, stakes: torch.Tensor
    ) -> int:
        nid = len(self.nodes)
        self.nodes.append(RiverNode(kind, actor, (), None, stakes))
        (self.fold_ids if kind == "fold" else self.showdown_ids).append(nid)
        return nid

    def _with_invest(
        self, actor: int, c0: torch.Tensor, c1: torch.Tensor, new_c: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor]:
        return (new_c, c1) if actor == 0 else (c0, new_c)

    def add_decision(
        self,
        actor: int,
        c0: torch.Tensor,
        c1: torch.Tensor,
        raises: int,
        facing_bet: bool,
        checked_once: bool,
    ) -> int:
        nid = len(self.nodes)
        self.nodes.append(RiverNode("decision", actor, (), None, None))
        self.decision_ids.append(nid)
        children, legal = (
            self._expand_facing(actor, c0, c1, raises)
            if facing_bet
            else self._expand_open(actor, c0, c1, checked_once)
        )
        self.nodes[nid] = RiverNode(
            "decision", actor, tuple(children), torch.stack(legal, dim=1), None
        )
        return nid

    def _expand_open(
        self, actor: int, c0: torch.Tensor, c1: torch.Tensor, checked_once: bool
    ) -> tuple[list[int], list[torch.Tensor]]:
        ones = torch.ones_like(self.spr, dtype=torch.bool)
        first = (
            self._add_terminal("showdown", -1, 0.5 + c0)
            if checked_once
            else self.add_decision(1 - actor, c0, c1, 0, False, True)
        )
        children, legal = [first], [ones]
        pot = 1.0 + c0 + c1
        c_act = c0 if actor == 0 else c1
        for frac in self.bet_fractions:
            new_c = c_act + frac * pot
            legal.append(new_c < NEAR_ALL_IN_FRAC * self.spr)
            nc0, nc1 = self._with_invest(actor, c0, c1, torch.minimum(new_c, self.spr))
            children.append(self.add_decision(1 - actor, nc0, nc1, 1, True, False))
        legal.append(ones)
        jc0, jc1 = self._with_invest(actor, c0, c1, self.spr)
        children.append(self.add_decision(1 - actor, jc0, jc1, self.max_raises, True, False))
        return children, legal

    def _expand_facing(
        self, actor: int, c0: torch.Tensor, c1: torch.Tensor, raises: int
    ) -> tuple[list[int], list[torch.Tensor]]:
        ones = torch.ones_like(self.spr, dtype=torch.bool)
        c_act, c_opp = (c0, c1) if actor == 0 else (c1, c0)
        children = [
            self._add_terminal("fold", 1 - actor, 0.5 + c_act),
            self._add_terminal("showdown", -1, 0.5 + c_opp),
        ]
        legal = [ones, ones]
        if raises < self.max_raises:
            can_raise = c_opp < self.spr
            pot_after = 1.0 + 2.0 * c_opp
            for frac in self.raise_fractions:
                new_c = c_opp + frac * pot_after
                legal.append(can_raise & (new_c < NEAR_ALL_IN_FRAC * self.spr))
                nc0, nc1 = self._with_invest(actor, c0, c1, torch.minimum(new_c, self.spr))
                children.append(self.add_decision(1 - actor, nc0, nc1, raises + 1, True, False))
            legal.append(can_raise)
            jc0, jc1 = self._with_invest(actor, c0, c1, self.spr)
            children.append(self.add_decision(1 - actor, jc0, jc1, self.max_raises, True, False))
        return children, legal


def build_river_tree(
    spr: torch.Tensor,
    *,
    bet_fractions: tuple[float, ...] = (0.5, 1.0),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 3,
) -> RiverTree:
    """Build a batched HU river betting tree for positive per-subgame SPRs."""
    if spr.ndim != 1 or spr.numel() == 0 or not bool((spr > 0).all().item()):
        raise ValueError("spr must be a non-empty 1D tensor of strictly positive values")
    if max_raises < 1:
        raise ValueError(f"max_raises must be >= 1, got {max_raises}")
    spr_f = spr.to(dtype=torch.float32)
    zeros = torch.zeros_like(spr_f)
    b = _TreeBuilder(spr_f, bet_fractions, raise_fractions, max_raises, [], [], [], [])
    b.add_decision(0, zeros, zeros, 0, False, False)
    return RiverTree(
        tuple(b.nodes),
        tuple(b.decision_ids),
        tuple(b.fold_ids),
        tuple(b.showdown_ids),
        int(spr_f.shape[0]),
        spr_f.device,
    )


def reachable_spots(tree: RiverTree) -> dict[int, torch.Tensor]:
    """For every node, the spots of the batch [B] where legal play can lead to it."""
    reachable = {0: torch.ones(tree.batch_size, dtype=torch.bool, device=tree.device)}
    for nid in tree.decision_ids:
        node = tree.nodes[nid]
        assert node.legal is not None
        for a, child in enumerate(node.children):
            reachable[child] = reachable[nid] & node.legal[:, a]
    return reachable


def group_by_legal_play(tree: RiverTree) -> list[torch.Tensor]:
    """Batch positions of the spots, grouped by which nodes legal play can lead to."""
    reachable = torch.stack(list(reachable_spots(tree).values()))
    _, groups = reachable.unique(dim=1, return_inverse=True)
    return [(groups == g).nonzero()[:, 0] for g in range(int(groups.max()) + 1)]


def drop_illegal_actions(tree: RiverTree) -> RiverTree:
    """The tree without illegal actions, for a batch where legal play leads to the same nodes."""
    nodes: list[RiverNode] = []

    def copy(nid: int) -> int:
        node, new_id = tree.nodes[nid], len(nodes)
        nodes.append(node)
        if node.legal is not None:
            legal = node.legal[0]
            kept = [c for c, ok in zip(node.children, legal.tolist(), strict=True) if ok]
            children = tuple(copy(c) for c in kept)
            nodes[new_id] = replace(node, children=children, legal=node.legal[:, legal])
        return new_id

    copy(0)
    ids = {
        kind: tuple(n for n, node in enumerate(nodes) if node.kind == kind)
        for kind in ("decision", "fold", "showdown")
    }
    return RiverTree(
        tuple(nodes),
        ids["decision"],
        ids["fold"],
        ids["showdown"],
        tree.batch_size,
        tree.device,
    )
