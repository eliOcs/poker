"""Static Dataflow Compiler for GPU-CFR (arXiv:2609.11923).

Compiles a finite extensive-form game once into flat GPU tensors organized into
depth-level execution blocks with static chance folding and compact infoset-action
indices, so every CFR iteration executes identical fixed-shape operations suitable
for CUDA Graph Replay.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Literal, TypeVar

import torch

from deepcfr.games import leduc

S = TypeVar("S")
A = TypeVar("A", bound=int)
PlayerId = Literal[0, 1]


@dataclass(frozen=True, slots=True)
class TerminalNode:
    utility_p0: float


@dataclass(frozen=True, slots=True)
class ChanceNode[S]:
    outcomes: list[tuple[int, float, S]]


@dataclass(frozen=True, slots=True)
class DecisionNode[A: int]:
    player: PlayerId
    infoset_key: str
    legal_actions: Sequence[A]
    features: list[float]


EfgNode = TerminalNode | ChanceNode[S] | DecisionNode[A]


@dataclass
class DepthLevelBlock:
    """All edges transitioning from depth d to depth d+1, split by node type."""

    depth: int
    chance_src: torch.Tensor
    chance_dst: torch.Tensor
    chance_prob: torch.Tensor
    p0_src: torch.Tensor
    p0_dst: torch.Tensor
    p0_ia: torch.Tensor
    p1_src: torch.Tensor
    p1_dst: torch.Tensor
    p1_ia: torch.Tensor


@dataclass
class CompiledGame:
    """Static flat-tensor representation of a finite 2-player zero-sum EFG."""

    device: torch.device
    num_nodes: int
    num_infosets: int
    num_ia: int
    max_actions: int
    max_depth: int

    node_player: torch.Tensor
    node_infoset: torch.Tensor
    node_chance_reach: torch.Tensor
    terminal_u0: torch.Tensor

    infoset_player: torch.Tensor
    infoset_size: torch.Tensor
    infoset_keys: list[str]
    infoset_legal_actions: list[list[int]]
    infoset_features: torch.Tensor

    ia_to_infoset: torch.Tensor
    ia_to_action: torch.Tensor
    infoset_action_to_ia: torch.Tensor
    infoset_legal_mask: torch.Tensor
    uniform_strategy_ia: torch.Tensor

    p0_nodes: torch.Tensor
    p0_node_infosets: torch.Tensor
    p1_nodes: torch.Tensor
    p1_node_infosets: torch.Tensor

    levels: list[DepthLevelBlock]


@dataclass(slots=True)
class _DepthEdgeLists:
    c_src: list[int] = field(default_factory=list)
    c_dst: list[int] = field(default_factory=list)
    c_prob: list[float] = field(default_factory=list)
    p0_src: list[int] = field(default_factory=list)
    p0_dst: list[int] = field(default_factory=list)
    p0_act: list[int] = field(default_factory=list)
    p0_info: list[int] = field(default_factory=list)
    p1_src: list[int] = field(default_factory=list)
    p1_dst: list[int] = field(default_factory=list)
    p1_act: list[int] = field(default_factory=list)
    p1_info: list[int] = field(default_factory=list)


@dataclass(slots=True)
class _InfosetEntry:
    iid: int
    player: PlayerId
    legal_actions: list[int]
    features: list[float]
    size: int = 0


_InfosetTable = dict[str, _InfosetEntry]
_NodeOwner = Literal[-2, -1, 0, 1]
_TERMINAL_OWNER: _NodeOwner = -2
_CHANCE_OWNER: _NodeOwner = -1


@dataclass(slots=True)
class _ExpandedTree:
    node_player: list[_NodeOwner] = field(default_factory=list)
    node_infoset: list[int] = field(default_factory=list)
    node_chance_reach: list[float] = field(default_factory=list)
    terminal_u0: list[float] = field(default_factory=list)
    infosets: _InfosetTable = field(default_factory=dict)
    levels: dict[int, _DepthEdgeLists] = field(default_factory=dict)
    max_depth: int = 0


def _checked_legal_actions[A: int](
    spec: DecisionNode[A], nid: int, depth: int, max_actions: int
) -> list[int]:
    legal_actions: list[int] = list(spec.legal_actions)
    if not legal_actions:
        raise ValueError(f"decision node {nid} at depth {depth} has no legal actions")
    if len(set(legal_actions)) != len(legal_actions):
        raise ValueError(
            f"decision node {nid} at depth {depth} has duplicate legal actions: {legal_actions}"
        )
    if any(a < 0 or a >= max_actions for a in legal_actions):
        raise ValueError(
            f"decision node {nid} at depth {depth} has action out of range 0..{max_actions - 1}: "
            f"{legal_actions}"
        )
    return legal_actions


def _register_infoset[A: int](
    table: _InfosetTable, spec: DecisionNode[A], legal_actions: list[int]
) -> int:
    entry = table.get(spec.infoset_key)
    if entry is None:
        entry = _InfosetEntry(
            iid=len(table), player=spec.player, legal_actions=legal_actions, features=spec.features
        )
        table[spec.infoset_key] = entry
    elif entry.player != spec.player or entry.legal_actions != legal_actions:
        raise ValueError(
            f"Inconsistent infoset {spec.infoset_key!r}: got player={spec.player}, legal={legal_actions}, "
            f"expected player={entry.player}, legal={entry.legal_actions}"
        )
    entry.size += 1
    return entry.iid


def _append_decision_edge(
    lvl: _DepthEdgeLists, player: PlayerId, src: int, dst: int, act: int, iid: int
) -> None:
    if player == 0:
        lvl.p0_src.append(src)
        lvl.p0_dst.append(dst)
        lvl.p0_act.append(act)
        lvl.p0_info.append(iid)
    else:
        lvl.p1_src.append(src)
        lvl.p1_dst.append(dst)
        lvl.p1_act.append(act)
        lvl.p1_info.append(iid)


def _expand_tree[S, A: int](
    root_state: S,
    classify_node_fn: Callable[[S], EfgNode[S, A]],
    step_fn: Callable[[S, A], S],
    max_actions: int,
) -> _ExpandedTree:
    tree = _ExpandedTree()
    queue: list[tuple[S, int, float]] = [(root_state, 0, 1.0)]
    head = 0
    while head < len(queue):
        nid = head
        state, depth, c_reach = queue[head]
        head += 1
        tree.node_chance_reach.append(c_reach)
        spec = classify_node_fn(state)
        if isinstance(spec, TerminalNode):
            tree.node_player.append(_TERMINAL_OWNER)
            tree.node_infoset.append(-1)
            tree.terminal_u0.append(float(spec.utility_p0))
            continue

        tree.terminal_u0.append(0.0)
        lvl = tree.levels.setdefault(depth, _DepthEdgeLists())
        tree.max_depth = max(tree.max_depth, depth + 1)
        if isinstance(spec, ChanceNode):
            if not spec.outcomes:
                raise ValueError(f"chance node {nid} at depth {depth} has no outcomes")
            tree.node_player.append(_CHANCE_OWNER)
            tree.node_infoset.append(-1)
            for _oid, prob, nxt in spec.outcomes:
                lvl.c_src.append(nid)
                lvl.c_dst.append(len(queue))
                lvl.c_prob.append(prob)
                queue.append((nxt, depth + 1, c_reach * prob))
        else:
            legal_actions = _checked_legal_actions(spec, nid, depth, max_actions)
            iid = _register_infoset(tree.infosets, spec, legal_actions)
            tree.node_player.append(spec.player)
            tree.node_infoset.append(iid)
            for act in spec.legal_actions:
                _append_decision_edge(lvl, spec.player, nid, len(queue), act, iid)
                queue.append((step_fn(state, act), depth + 1, c_reach))
    return tree


@dataclass(frozen=True, slots=True)
class _InfosetActionIndex:
    ia_to_infoset: list[int]
    ia_to_action: list[int]
    uniform_strategy: list[float]
    infoset_action_to_ia: torch.Tensor
    infoset_legal_mask: torch.Tensor


def _infoset_action_index(
    infoset_legal_actions: list[list[int]], max_actions: int
) -> _InfosetActionIndex:
    num_infosets = len(infoset_legal_actions)
    index = _InfosetActionIndex(
        ia_to_infoset=[],
        ia_to_action=[],
        uniform_strategy=[],
        infoset_action_to_ia=torch.full((num_infosets, max_actions), -1, dtype=torch.long),
        infoset_legal_mask=torch.zeros((num_infosets, max_actions), dtype=torch.bool),
    )
    for iid, acts in enumerate(infoset_legal_actions):
        u_prob = 1.0 / len(acts)
        for a in acts:
            ia = len(index.ia_to_infoset)
            index.ia_to_infoset.append(iid)
            index.ia_to_action.append(a)
            index.uniform_strategy.append(u_prob)
            index.infoset_action_to_ia[iid, a] = ia
            index.infoset_legal_mask[iid, a] = True
    return index


def _depth_level_blocks(
    level_edges: dict[int, _DepthEdgeLists],
    max_depth: int,
    infoset_action_to_ia: torch.Tensor,
    dev: torch.device,
) -> list[DepthLevelBlock]:
    def long_tensor(values: list[int]) -> torch.Tensor:
        return torch.tensor(values, dtype=torch.long, device=dev)

    def ia_tensor(infosets: list[int], actions: list[int]) -> torch.Tensor:
        return long_tensor(
            [int(infoset_action_to_ia[i, a]) for i, a in zip(infosets, actions, strict=True)]
        )

    levels: list[DepthLevelBlock] = []
    for d in range(max_depth):
        if d not in level_edges:
            raise RuntimeError(
                f"compiled game tree is missing edge block for depth {d} (< max_depth={max_depth})"
            )
        lvl = level_edges[d]
        levels.append(
            DepthLevelBlock(
                depth=d,
                chance_src=long_tensor(lvl.c_src),
                chance_dst=long_tensor(lvl.c_dst),
                chance_prob=torch.tensor(lvl.c_prob, dtype=torch.float32, device=dev),
                p0_src=long_tensor(lvl.p0_src),
                p0_dst=long_tensor(lvl.p0_dst),
                p0_ia=ia_tensor(lvl.p0_info, lvl.p0_act),
                p1_src=long_tensor(lvl.p1_src),
                p1_dst=long_tensor(lvl.p1_dst),
                p1_ia=ia_tensor(lvl.p1_info, lvl.p1_act),
            )
        )
    return levels


def compile_efg[S, A: int](
    root_state: S,
    classify_node_fn: Callable[[S], EfgNode[S, A]],
    step_fn: Callable[[S, A], S],
    max_actions: int,
    device: torch.device | str = "cpu",
) -> CompiledGame:
    """BFS-compile an extensive-form game into static depth-level GPU tensors."""
    dev = torch.device(device)
    tree = _expand_tree(root_state, classify_node_fn, step_fn, max_actions)
    infosets = list(tree.infosets.values())
    infoset_legal_actions = [e.legal_actions for e in infosets]
    ia = _infoset_action_index(infoset_legal_actions, max_actions)
    levels = _depth_level_blocks(tree.levels, tree.max_depth, ia.infoset_action_to_ia, dev)

    node_player_t = torch.tensor(tree.node_player, dtype=torch.int8, device=dev)
    node_infoset_t = torch.tensor(tree.node_infoset, dtype=torch.long, device=dev)
    p0_nodes = torch.nonzero(node_player_t == 0, as_tuple=False).squeeze(-1)
    p1_nodes = torch.nonzero(node_player_t == 1, as_tuple=False).squeeze(-1)

    return CompiledGame(
        device=dev,
        num_nodes=len(tree.node_player),
        num_infosets=len(infosets),
        num_ia=len(ia.ia_to_infoset),
        max_actions=max_actions,
        max_depth=tree.max_depth,
        node_player=node_player_t,
        node_infoset=node_infoset_t,
        node_chance_reach=torch.tensor(tree.node_chance_reach, dtype=torch.float32, device=dev),
        terminal_u0=torch.tensor(tree.terminal_u0, dtype=torch.float32, device=dev),
        infoset_player=torch.tensor([e.player for e in infosets], dtype=torch.int8, device=dev),
        infoset_size=torch.tensor([e.size for e in infosets], dtype=torch.float32, device=dev),
        infoset_keys=list(tree.infosets),
        infoset_legal_actions=infoset_legal_actions,
        infoset_features=torch.tensor(
            [e.features for e in infosets], dtype=torch.float32, device=dev
        ),
        ia_to_infoset=torch.tensor(ia.ia_to_infoset, dtype=torch.long, device=dev),
        ia_to_action=torch.tensor(ia.ia_to_action, dtype=torch.long, device=dev),
        infoset_action_to_ia=ia.infoset_action_to_ia.to(dev),
        infoset_legal_mask=ia.infoset_legal_mask.to(dev),
        uniform_strategy_ia=torch.tensor(ia.uniform_strategy, dtype=torch.float32, device=dev),
        p0_nodes=p0_nodes,
        p0_node_infosets=node_infoset_t.index_select(0, p0_nodes),
        p1_nodes=p1_nodes,
        p1_node_infosets=node_infoset_t.index_select(0, p1_nodes),
        levels=levels,
    )


def _classify_leduc_node(s: leduc.LeducState) -> EfgNode[leduc.LeducState, leduc.LeducAction]:
    if s.is_terminal:
        return TerminalNode(utility_p0=float(s.terminal_utility_p0()))
    if s.is_chance:
        return ChanceNode(outcomes=leduc.chance_outcomes(s))
    return DecisionNode(
        player=s.acting,
        infoset_key=s.infoset_key(),
        legal_actions=s.legal_actions(),
        features=s.encode_features(),
    )


def compile_leduc(device: torch.device | str = "cpu") -> CompiledGame:
    """Compile standard 2-player Leduc Hold'em into static GPU-CFR dataflow arrays."""
    return compile_efg(
        root_state=leduc.initial_state(),
        classify_node_fn=_classify_leduc_node,
        step_fn=leduc.apply_action,
        max_actions=leduc.NUM_ACTIONS,
        device=device,
    )
