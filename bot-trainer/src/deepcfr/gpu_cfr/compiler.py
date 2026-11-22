"""Static Dataflow Compiler for GPU-CFR (arXiv:2609.11923).

Compiles a finite extensive-form game once into flat GPU tensors organized into
depth-level execution blocks with static chance folding and compact infoset-action
indices, so every CFR iteration executes identical fixed-shape operations suitable
for CUDA Graph Replay.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Generic, Literal, TypeVar

import torch

from deepcfr.games import leduc

S = TypeVar("S")
PlayerId = Literal[0, 1]


@dataclass(frozen=True, slots=True)
class TerminalNode:
    utility_p0: float


@dataclass(frozen=True, slots=True)
class ChanceNode(Generic[S]):
    outcomes: list[tuple[int, float, S]]


@dataclass(frozen=True, slots=True)
class DecisionNode:
    player: PlayerId
    infoset_key: str
    legal_actions: list[int]
    features: list[float]


EfgNode = TerminalNode | ChanceNode[S] | DecisionNode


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
    terminal_mask: torch.Tensor
    terminal_u0: torch.Tensor

    infoset_player: torch.Tensor
    infoset_num_actions: torch.Tensor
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


def compile_efg(
    root_state: S,
    classify_node_fn: Callable[[S], EfgNode[S]],
    step_fn: Callable[[S, int], S],
    max_actions: int,
    device: torch.device | str = "cpu",
) -> CompiledGame:
    """BFS-compile an extensive-form game into static depth-level GPU tensors."""
    dev = torch.device(device)

    node_player: list[int] = []
    node_infoset: list[int] = []
    node_chance_reach: list[float] = []
    terminal_u0: list[float] = []
    node_depth: list[int] = []

    infoset_map: dict[str, int] = {}
    infoset_keys: list[str] = []
    infoset_player: list[PlayerId] = []
    infoset_legal_actions: list[list[int]] = []
    infoset_features: list[list[float]] = []
    infoset_size: list[int] = []

    level_edges: dict[int, _DepthEdgeLists] = {}

    def get_level(d: int) -> _DepthEdgeLists:
        lvl = level_edges.get(d)
        if lvl is None:
            lvl = _DepthEdgeLists()
            level_edges[d] = lvl
        return lvl

    def register_infoset(spec: DecisionNode, nid: int, depth: int) -> int:
        if not spec.legal_actions:
            raise ValueError(f"decision node {nid} at depth {depth} has no legal actions")
        if len(set(spec.legal_actions)) != len(spec.legal_actions):
            raise ValueError(
                f"decision node {nid} at depth {depth} has duplicate legal actions: {spec.legal_actions}"
            )
        if any(a < 0 or a >= max_actions for a in spec.legal_actions):
            raise ValueError(
                f"decision node {nid} at depth {depth} has action out of range 0..{max_actions - 1}: "
                f"{spec.legal_actions}"
            )
        iid = infoset_map.get(spec.infoset_key)
        if iid is None:
            iid = len(infoset_keys)
            infoset_map[spec.infoset_key] = iid
            infoset_keys.append(spec.infoset_key)
            infoset_player.append(spec.player)
            infoset_legal_actions.append(spec.legal_actions)
            infoset_features.append(spec.features)
            infoset_size.append(0)
        elif infoset_player[iid] != spec.player or infoset_legal_actions[iid] != spec.legal_actions:
            raise ValueError(
                f"Inconsistent infoset {spec.infoset_key!r}: got player={spec.player}, legal={spec.legal_actions}, "
                f"expected player={infoset_player[iid]}, legal={infoset_legal_actions[iid]}"
            )
        infoset_size[iid] += 1
        return iid

    queue: list[tuple[S, int, float]] = [(root_state, 0, 1.0)]
    head = 0
    max_depth = 0
    while head < len(queue):
        nid = head
        state, depth, c_reach = queue[head]
        head += 1
        node_depth.append(depth)
        node_chance_reach.append(c_reach)
        spec = classify_node_fn(state)
        if isinstance(spec, TerminalNode):
            node_player.append(-2)
            node_infoset.append(-1)
            terminal_u0.append(float(spec.utility_p0))
            continue

        terminal_u0.append(0.0)
        lvl = get_level(depth)
        next_depth = depth + 1
        if next_depth > max_depth:
            max_depth = next_depth

        if isinstance(spec, ChanceNode):
            if not spec.outcomes:
                raise ValueError(f"chance node {nid} at depth {depth} has no outcomes")
            node_player.append(-1)
            node_infoset.append(-1)
            for _oid, prob, nxt in spec.outcomes:
                cid = len(queue)
                queue.append((nxt, next_depth, c_reach * prob))
                lvl.c_src.append(nid)
                lvl.c_dst.append(cid)
                lvl.c_prob.append(prob)
        else:
            iid = register_infoset(spec, nid, depth)
            node_player.append(spec.player)
            node_infoset.append(iid)
            for act in spec.legal_actions:
                cid = len(queue)
                queue.append((step_fn(state, act), next_depth, c_reach))
                if spec.player == 0:
                    lvl.p0_src.append(nid)
                    lvl.p0_dst.append(cid)
                    lvl.p0_act.append(act)
                    lvl.p0_info.append(iid)
                else:
                    lvl.p1_src.append(nid)
                    lvl.p1_dst.append(cid)
                    lvl.p1_act.append(act)
                    lvl.p1_info.append(iid)

    num_nodes = len(node_player)
    num_infosets = len(infoset_keys)

    ia_to_infoset_list: list[int] = []
    ia_to_action_list: list[int] = []
    uniform_strat_list: list[float] = []
    infoset_action_to_ia_cpu = torch.full((num_infosets, max_actions), -1, dtype=torch.long)
    infoset_legal_mask_cpu = torch.zeros((num_infosets, max_actions), dtype=torch.bool)
    infoset_num_actions_list: list[int] = []

    for iid, acts in enumerate(infoset_legal_actions):
        n_acts = len(acts)
        infoset_num_actions_list.append(n_acts)
        u_prob = 1.0 / n_acts
        for a in acts:
            ia = len(ia_to_infoset_list)
            ia_to_infoset_list.append(iid)
            ia_to_action_list.append(a)
            uniform_strat_list.append(u_prob)
            infoset_action_to_ia_cpu[iid, a] = ia
            infoset_legal_mask_cpu[iid, a] = True

    num_ia = len(ia_to_infoset_list)

    levels: list[DepthLevelBlock] = []
    for d in range(max_depth):
        if d not in level_edges:
            raise RuntimeError(
                f"compiled game tree is missing edge block for depth {d} (< max_depth={max_depth})"
            )
        lvl = level_edges[d]
        p0_ia = [int(infoset_action_to_ia_cpu[i, a]) for i, a in zip(lvl.p0_info, lvl.p0_act)]
        p1_ia = [int(infoset_action_to_ia_cpu[i, a]) for i, a in zip(lvl.p1_info, lvl.p1_act)]
        levels.append(
            DepthLevelBlock(
                depth=d,
                chance_src=torch.tensor(lvl.c_src, dtype=torch.long, device=dev),
                chance_dst=torch.tensor(lvl.c_dst, dtype=torch.long, device=dev),
                chance_prob=torch.tensor(lvl.c_prob, dtype=torch.float32, device=dev),
                p0_src=torch.tensor(lvl.p0_src, dtype=torch.long, device=dev),
                p0_dst=torch.tensor(lvl.p0_dst, dtype=torch.long, device=dev),
                p0_ia=torch.tensor(p0_ia, dtype=torch.long, device=dev),
                p1_src=torch.tensor(lvl.p1_src, dtype=torch.long, device=dev),
                p1_dst=torch.tensor(lvl.p1_dst, dtype=torch.long, device=dev),
                p1_ia=torch.tensor(p1_ia, dtype=torch.long, device=dev),
            )
        )

    node_player_t = torch.tensor(node_player, dtype=torch.int8, device=dev)
    node_infoset_t = torch.tensor(node_infoset, dtype=torch.long, device=dev)
    p0_nodes = torch.nonzero(node_player_t == 0, as_tuple=False).squeeze(-1)
    p1_nodes = torch.nonzero(node_player_t == 1, as_tuple=False).squeeze(-1)

    return CompiledGame(
        device=dev,
        num_nodes=num_nodes,
        num_infosets=num_infosets,
        num_ia=num_ia,
        max_actions=max_actions,
        max_depth=max_depth,
        node_player=node_player_t,
        node_infoset=node_infoset_t,
        node_chance_reach=torch.tensor(node_chance_reach, dtype=torch.float32, device=dev),
        terminal_mask=(node_player_t == -2),
        terminal_u0=torch.tensor(terminal_u0, dtype=torch.float32, device=dev),
        infoset_player=torch.tensor(infoset_player, dtype=torch.int8, device=dev),
        infoset_num_actions=torch.tensor(infoset_num_actions_list, dtype=torch.long, device=dev),
        infoset_size=torch.tensor(infoset_size, dtype=torch.float32, device=dev),
        infoset_keys=infoset_keys,
        infoset_legal_actions=infoset_legal_actions,
        infoset_features=torch.tensor(infoset_features, dtype=torch.float32, device=dev),
        ia_to_infoset=torch.tensor(ia_to_infoset_list, dtype=torch.long, device=dev),
        ia_to_action=torch.tensor(ia_to_action_list, dtype=torch.long, device=dev),
        infoset_action_to_ia=infoset_action_to_ia_cpu.to(dev),
        infoset_legal_mask=infoset_legal_mask_cpu.to(dev),
        uniform_strategy_ia=torch.tensor(uniform_strat_list, dtype=torch.float32, device=dev),
        p0_nodes=p0_nodes,
        p0_node_infosets=node_infoset_t.index_select(0, p0_nodes),
        p1_nodes=p1_nodes,
        p1_node_infosets=node_infoset_t.index_select(0, p1_nodes),
        levels=levels,
    )


def _classify_leduc_node(s: leduc.LeducState) -> EfgNode[leduc.LeducState]:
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
