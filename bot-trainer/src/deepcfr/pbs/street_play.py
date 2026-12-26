"""DCFR+ learning and evaluation of one heads-up betting street, whatever its ends are worth."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import torch

from .river_tree import RiverNode, RiverTree

Tables = dict[int, torch.Tensor]  # decision node -> [B, A, combos]
Reaches = tuple[torch.Tensor, torch.Tensor]  # both players' [B, combos]
# Both players' reaches at every node, and a player -> that player's values at every terminal node.
EndValues = Callable[[list[torch.Tensor], list[torch.Tensor], int], Tables]


@dataclass(frozen=True, slots=True)
class Learned:
    """DCFR+ state for every decision of a batched tree."""

    regrets: Tables
    sums: Tables


def legal_actions(node: RiverNode) -> torch.Tensor:
    """The legal-action mask [B, A] of a decision node."""
    assert node.legal is not None
    return node.legal


def end_stakes(node: RiverNode) -> torch.Tensor:
    """What each player has at stake [B] at a terminal node."""
    assert node.stakes is not None
    return node.stakes


def regret_match(regrets: torch.Tensor, legal: torch.Tensor) -> torch.Tensor:
    """Convert batched regrets [B, A, C] and legal mask [B, A] into a valid strategy."""
    pos = regrets.clamp_min(0.0) * legal[:, :, None]
    denom = pos.sum(dim=1, keepdim=True)
    legal_f = legal[:, :, None].to(dtype=regrets.dtype)
    uniform = legal_f / legal_f.sum(dim=1, keepdim=True)
    return torch.where(denom > 1e-12, pos / denom.clamp_min(1e-12), uniform)


def start_learning(tree: RiverTree, combos: int) -> Learned:
    """Fresh state, which plays every legal action equally often."""

    def zeros() -> Tables:
        legal = {n: legal_actions(tree.nodes[n]) for n in tree.decision_ids}
        return {n: torch.zeros((*m.shape, combos), device=m.device) for n, m in legal.items()}

    return Learned(zeros(), zeros())


def _match_all(tree: RiverTree, weights: Tables) -> Tables:
    return {n: regret_match(weights[n], legal_actions(tree.nodes[n])) for n in tree.decision_ids}


def average_strategies(tree: RiverTree, learned: Learned) -> Tables:
    """The average play so far, which is what converges to equilibrium."""
    return _match_all(tree, learned.sums)


def propagate_reaches(
    tree: RiverTree, strategies: Tables, root_reach: torch.Tensor, player: int
) -> list[torch.Tensor]:
    """Propagate one player's reach tensor [B, C] down all nodes of a single-street tree."""
    reaches: list[torch.Tensor] = [root_reach] * len(tree.nodes)
    for nid in tree.decision_ids:
        node = tree.nodes[nid]
        parent_r = reaches[nid]
        if node.actor == player:
            strat = strategies[nid]
            for a, cid in enumerate(node.children):
                reaches[cid] = parent_r * strat[:, a, :]
        else:
            for cid in node.children:
                reaches[cid] = parent_r
    return reaches


def learn_street(
    tree: RiverTree,
    end_values: EndValues,
    learned: Learned,
    roots: Reaches,
    player: int,
    iteration: int,
) -> torch.Tensor:
    """Improve one player's strategy in place; return their root CFVs before the update."""
    current = _match_all(tree, learned.regrets)
    r0, r1 = (propagate_reaches(tree, current, root, p) for p, root in enumerate(roots))
    my_reaches = (r0, r1)[player]
    vals = end_values(r0, r1, player)
    pos_disc = (iteration**1.5) / (iteration**1.5 + 1.0)
    for nid in reversed(tree.decision_ids):
        node = tree.nodes[nid]
        gains = torch.stack([vals[cid] for cid in node.children], dim=1)
        if node.actor != player:
            vals[nid] = gains.sum(dim=1)
            continue
        strat = current[nid]
        vals[nid] = (strat * gains).sum(dim=1)
        gains.sub_(vals[nid][:, None, :]).mul_(legal_actions(node)[:, :, None])
        learned.regrets[nid].mul_(pos_disc).add_(gains).clamp_min_(0.0)
        learned.sums[nid].add_(my_reaches[nid][:, None, :] * strat, alpha=float(iteration**2))
    return vals[0]


def eval_strategy(
    tree: RiverTree,
    end_values: EndValues,
    strategies: Tables,
    roots: Reaches,
    player: int,
    *,
    best_response: bool = False,
) -> torch.Tensor:
    """One player's root CFVs [B, C] when both follow the strategies or the player exploits them."""
    r0, r1 = (propagate_reaches(tree, strategies, root, p) for p, root in enumerate(roots))
    vals = end_values(r0, r1, player)
    for nid in reversed(tree.decision_ids):
        node = tree.nodes[nid]
        choices = torch.stack([vals[cid] for cid in node.children], dim=1)
        if node.actor != player:
            vals[nid] = choices.sum(dim=1)
        elif best_response:
            illegal = ~legal_actions(node)[:, :, None]
            vals[nid] = choices.masked_fill(illegal, float("-inf")).max(dim=1).values
        else:
            vals[nid] = (strategies[nid] * choices).sum(dim=1)
    return vals[0]
