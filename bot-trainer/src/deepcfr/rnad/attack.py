"""Train a fresh opponent against a policy that never changes, to see how much it can win."""

from __future__ import annotations

import copy

import numpy as np
import torch

from deepcfr.games.nlhe6max_state import FULL_RING_SEATS
from deepcfr.native.rnad_rollout import (
    NativeRNaDBatch,
    run_native_rnad_rollout,
    take_trajectories,
)

from .match import PolicyFn, act_by_seat, rnad_policy
from .nlhe_trainer import (
    NLHERNaDConfig,
    cosine_lr,
    fit_rollout,
    sample_training_tables,
    validate_config,
)
from .transformer import ActionSequenceTransformer


def _explore(policy: PolicyFn, share: float) -> PolicyFn:
    def probs(infosets: list[torch.Tensor], legal: torch.Tensor) -> torch.Tensor:
        uniform = legal / legal.sum(dim=-1, keepdim=True)
        return (1.0 - share) * policy(infosets, legal) + share * uniform

    return probs


def _attack_once(
    attacker: PolicyFn,
    target: PolicyFn,
    rng: np.random.Generator,
    generator: torch.Generator,
    cfg: NLHERNaDConfig,
) -> NativeRNaDBatch:
    """Play hands with one attacker at each table and return only its decisions."""
    tables = sample_training_tables(rng, cfg)
    lots = np.where(tables.stacks > 0, rng.random(tables.stacks.shape), -1.0)
    attacker_seat = lots.argmax(axis=1)

    def infer(*views: np.ndarray) -> tuple[np.ndarray, ...]:
        actions, log_p = act_by_seat(attacker, target, attacker_seat, generator, *views)
        return actions, log_p, log_p, log_p

    batch = run_native_rnad_rollout(infer, tables, eta=0.0)
    hand, seat = np.divmod(batch.deciders, FULL_RING_SEATS)
    return take_trajectories(batch, np.flatnonzero(attacker_seat[hand] == seat))


def train_attacker(
    target: PolicyFn, start: ActionSequenceTransformer, cfg: NLHERNaDConfig
) -> ActionSequenceTransformer:
    """Teach a copy of `start` to win as much as it can from copies of `target`.

    What it wins is a lower bound on how much the target can lose, since a longer or luckier
    attack might find more.
    """
    validate_config(cfg)
    if cfg.eta != 0.0:
        raise ValueError(f"An attacker maximizes winnings, so eta must be 0, got {cfg.eta}")
    dev = torch.device(cfg.device)
    net = copy.deepcopy(start).to(dev)
    opt = torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    rng = np.random.default_rng(cfg.seed)
    generator = torch.Generator(dev).manual_seed(cfg.seed)
    attacker = _explore(rnad_policy(net), cfg.exploration_eps)
    for finished in range(cfg.rounds):
        batch = _attack_once(attacker, target, rng, generator, cfg)
        opt.param_groups[0]["lr"] = cosine_lr(cfg, finished)
        fit_rollout(net, opt, batch, cfg, dev)
    return net.eval()
