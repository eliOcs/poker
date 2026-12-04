from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch
from numpy.typing import NDArray

from deepcfr.evaluator import sample_abstract_actions
from deepcfr.features import (
    NLHE_FEATURE_DIM,
    encode_states_batch,
)
from deepcfr.games.abstraction import NUM_ACTIONS, AbstractActionId, LegalActionSet
from deepcfr.games.nlhe6max import apply_abstract_action, sample_random_hands
from deepcfr.games.nlhe6max_state import BIG_BLIND, NUM_SEATS, NLHEState, StackMode, TerminalPhase
from deepcfr.networks import NLHEDeepCFRNet, regret_matching


@dataclass(frozen=True, slots=True)
class _Unexpanded:
    pass


@dataclass(frozen=True, slots=True)
class _OpponentExpansion:
    child_id: int


@dataclass(frozen=True, slots=True)
class _TraverserExpansion:
    features: np.ndarray
    legal_mask: NDArray[np.bool_]
    probs: np.ndarray
    children: list[tuple[AbstractActionId, int]]


_NodeExpansion = _Unexpanded | _OpponentExpansion | _TraverserExpansion
_UNEXPANDED = _Unexpanded()


@dataclass(slots=True)
class _TreeNode:
    hand_idx: int
    traverser: int
    state: NLHEState
    expansion: _NodeExpansion = _UNEXPANDED
    value: float = 0.0


@torch.no_grad()
def infer_regret_probs(
    adv_net: NLHEDeepCFRNet,
    feats_np: np.ndarray,
    masks_np: np.ndarray,
    device: torch.device,
) -> np.ndarray:
    """Single batched GPU forward pass for regret-matched probabilities."""
    adv_net.eval()
    x = torch.from_numpy(feats_np).to(device=device, dtype=torch.float32, non_blocking=True)
    m = torch.from_numpy(masks_np).to(device=device, dtype=torch.bool, non_blocking=True)
    if device.type == "cuda":
        with torch.amp.autocast("cuda", dtype=torch.bfloat16):
            adv = adv_net(x)
        probs = regret_matching(adv.to(torch.float32), m)
    else:
        adv = adv_net(x)
        probs = regret_matching(adv, m)
    return probs.cpu().numpy()


_Sample = tuple[np.ndarray, NDArray[np.bool_], np.ndarray]


def _stack_samples(samples: list[_Sample]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    if not samples:
        return (
            np.empty((0, NLHE_FEATURE_DIM), dtype=np.float32),
            np.empty((0, NUM_ACTIONS), dtype=np.bool_),
            np.empty((0, NUM_ACTIONS), dtype=np.float32),
        )
    feats, masks, targets = zip(*samples, strict=True)
    return np.stack(feats, axis=0), np.stack(masks, axis=0), np.stack(targets, axis=0)


def _check_regret_probs(probs_np: np.ndarray, masks_np: np.ndarray) -> None:
    if not np.isfinite(probs_np).all() or bool((probs_np < 0.0).any()):
        raise ValueError("Advantage network produced negative or non-finite action probabilities")
    if bool((probs_np[~masks_np] > 0.0).any()):
        raise ValueError("Advantage network assigned probability to an illegal action")
    if not np.allclose(probs_np.sum(axis=1), 1.0, atol=1e-4):
        raise ValueError("Advantage network action probabilities do not sum to 1")


def _append_child(nodes: list[_TreeNode], parent: _TreeNode, state: NLHEState) -> int:
    cid = len(nodes)
    nodes.append(_TreeNode(hand_idx=parent.hand_idx, traverser=parent.traverser, state=state))
    return cid


@dataclass(frozen=True, slots=True)
class _FrontierDecision:
    nid: int
    legal: LegalActionSet
    features: np.ndarray
    legal_mask: NDArray[np.bool_]
    probs: np.ndarray
    sampled_action: AbstractActionId


def _frontier_decisions(
    nodes: list[_TreeNode],
    frontier: list[int],
    adv_net: NLHEDeepCFRNet,
    device: torch.device,
    rng: np.random.Generator,
) -> list[_FrontierDecision]:
    active: list[tuple[int, LegalActionSet]] = []
    states: list[NLHEState] = []
    for nid in frontier:
        node = nodes[nid]
        st = node.state
        if isinstance(st.phase, TerminalPhase):
            node.value = float(st.phase.payoffs[node.traverser]) / float(BIG_BLIND)
            continue
        active.append((nid, st.legal_actions()))
        states.append(st)
    if not active:
        return []

    legals = [legal for _, legal in active]
    feats_np = encode_states_batch(states, legals)
    masks_np = np.asarray([legal.mask() for legal in legals], dtype=np.bool_)
    probs_np = infer_regret_probs(adv_net, feats_np, masks_np, device)
    _check_regret_probs(probs_np, masks_np)
    sampled_actions = sample_abstract_actions(probs_np, rng)
    return [
        _FrontierDecision(nid, legal, features, mask, probs, sampled)
        for (nid, legal), features, mask, probs, sampled in zip(
            active, feats_np, masks_np, probs_np, sampled_actions, strict=True
        )
    ]


def _expand_every_action(
    nodes: list[_TreeNode], node: _TreeNode, legal: LegalActionSet
) -> list[tuple[AbstractActionId, int]]:
    return [
        (
            act.action_id,
            _append_child(
                nodes, node, apply_abstract_action(node.state, act.action_id, legal, in_place=False)
            ),
        )
        for act in legal.actions
    ]


def _expand_batched_frontier(
    *,
    nodes: list[_TreeNode],
    frontier: list[int],
    hand_node_counts: list[int],
    adv_net: NLHEDeepCFRNet,
    device: torch.device,
    max_nodes_per_hand: int,
    rng: np.random.Generator,
    strat_samples: list[_Sample],
) -> None:
    while decisions := _frontier_decisions(nodes, frontier, adv_net, device, rng):
        next_frontier: list[int] = []
        for decision in decisions:
            node = nodes[decision.nid]
            is_trav = node.state.acting_seat == node.traverser
            if is_trav and hand_node_counts[node.hand_idx] < max_nodes_per_hand:
                children = _expand_every_action(nodes, node, decision.legal)
                hand_node_counts[node.hand_idx] += len(children)
                next_frontier.extend(cid for _, cid in children)
                node.expansion = _TraverserExpansion(
                    features=decision.features,
                    legal_mask=decision.legal_mask,
                    probs=decision.probs,
                    children=children,
                )
                continue
            if not is_trav:
                strat_samples.append((decision.features, decision.legal_mask, decision.probs))
            child_st = apply_abstract_action(
                node.state, decision.sampled_action, decision.legal, in_place=False
            )
            cid = _append_child(nodes, node, child_st)
            node.expansion = _OpponentExpansion(child_id=cid)
            next_frontier.append(cid)
        frontier = next_frontier


def _root_nodes(roots: list[NLHEState], hand_offset: int) -> list[_TreeNode]:
    return [
        _TreeNode(hand_idx=i, traverser=(hand_offset + i) % NUM_SEATS, state=st)
        for i, st in enumerate(roots)
    ]


def _traverser_value_and_regrets(
    nodes: list[_TreeNode], exp: _TraverserExpansion
) -> tuple[float, np.ndarray]:
    action_vals = np.zeros(NUM_ACTIONS, dtype=np.float32)
    node_val = 0.0
    for a, cid in exp.children:
        v_a = nodes[cid].value
        action_vals[a] = v_a
        node_val += float(exp.probs[a]) * v_a
    regrets = np.zeros(NUM_ACTIONS, dtype=np.float32)
    for a, _cid in exp.children:
        regrets[a] = action_vals[a] - node_val
    return node_val, regrets


def _backpropagate_values(nodes: list[_TreeNode], adv_samples: list[_Sample]) -> None:
    for nid in range(len(nodes) - 1, -1, -1):
        node = nodes[nid]
        if isinstance(node.state.phase, TerminalPhase):
            continue
        match node.expansion:
            case _TraverserExpansion() as exp:
                node.value, regrets = _traverser_value_and_regrets(nodes, exp)
                adv_samples.append((exp.features, exp.legal_mask, regrets))
            case _OpponentExpansion(child_id=child_id):
                node.value = nodes[child_id].value
            case _Unexpanded():
                raise RuntimeError(f"non-terminal traversal node {nid} was never expanded")


def run_batched_external_traversals(
    adv_net: NLHEDeepCFRNet,
    *,
    num_traversals: int,
    batch_size: int,
    rng: np.random.Generator,
    device: torch.device,
    stack_mode: StackMode = "variable",
    min_stack_bb: float = 20.0,
    max_stack_bb: float = 200.0,
    max_nodes_per_hand: int = 96,
) -> tuple[
    tuple[np.ndarray, np.ndarray, np.ndarray],
    tuple[np.ndarray, np.ndarray, np.ndarray],
    dict[str, int],
]:
    """Run `num_traversals` 6-max External-Sampling MCCFR traversals using batched GPU inference.

    Returns:
        adv_data:   (feats [Na, F], masks [Na, A], regrets [Na, A])
        strat_data: (feats [Ns, F], masks [Ns, A], probs   [Ns, A])
        counters:   dict of traversal counts (nodes_visited, adv_samples, strat_samples)
    """
    if num_traversals < 0:
        raise ValueError(f"num_traversals must be non-negative, got {num_traversals}")
    if batch_size <= 0:
        raise ValueError(f"batch_size must be positive, got {batch_size}")
    if max_nodes_per_hand <= 0:
        raise ValueError(f"max_nodes_per_hand must be positive, got {max_nodes_per_hand}")
    adv_samples: list[_Sample] = []
    strat_samples: list[_Sample] = []

    total_nodes = 0
    remaining = num_traversals
    hand_offset = 0

    while remaining > 0:
        cur_b = min(batch_size, remaining)
        remaining -= cur_b

        roots = sample_random_hands(
            rng,
            cur_b,
            num_seats=NUM_SEATS,
            stack_mode=stack_mode,
            min_stack_bb=min_stack_bb,
            max_stack_bb=max_stack_bb,
        )

        nodes = _root_nodes(roots, hand_offset)
        hand_offset += cur_b

        _expand_batched_frontier(
            nodes=nodes,
            frontier=list(range(len(nodes))),
            hand_node_counts=[1] * cur_b,
            adv_net=adv_net,
            device=device,
            max_nodes_per_hand=max_nodes_per_hand,
            rng=rng,
            strat_samples=strat_samples,
        )

        total_nodes += len(nodes)

        _backpropagate_values(nodes, adv_samples)

    adv_data = _stack_samples(adv_samples)
    strat_data = _stack_samples(strat_samples)
    return (
        adv_data,
        strat_data,
        {
            "nodes_visited": total_nodes,
            "adv_samples": int(adv_data[0].shape[0]),
            "strat_samples": int(strat_data[0].shape[0]),
        },
    )
