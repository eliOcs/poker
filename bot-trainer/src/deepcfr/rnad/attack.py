"""Train a fresh opponent against a policy that never changes, to see how much it can win."""

from __future__ import annotations

import copy
from dataclasses import fields
from pathlib import Path

import numpy as np
import torch

from deepcfr.games.nlhe6max_state import FULL_RING_SEATS
from deepcfr.native.rnad_rollout import (
    NativeRNaDBatch,
    run_native_rnad_rollout,
    take_trajectories,
)
from deepcfr.train_state import atomic_torch_save

from .live_search import answered_by_search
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


def _where_live_plays_the_blueprint(attacker: PolicyFn, target: PolicyFn) -> PolicyFn:
    """Play like the target wherever the live engine would search."""

    def probs(infosets: list[torch.Tensor], legal: torch.Tensor) -> torch.Tensor:
        searched = answered_by_search(infosets).unsqueeze(1)
        return torch.where(searched, target(infosets, legal), attacker(infosets, legal))

    return probs


def _drop_searched_steps(batch: NativeRNaDBatch) -> NativeRNaDBatch:
    """Learn only from the attacker's own decisions, each hand's last one earning its payoff."""
    views = (batch.card_ids, batch.state_feats, batch.action_tokens, batch.action_pad_mask)
    kept = ~answered_by_search([torch.as_tensor(view) for view in views]).numpy()
    trajectory = np.repeat(np.arange(len(batch.traj_lengths)), batch.traj_lengths)
    lengths = np.bincount(trajectory[kept], minlength=len(batch.traj_lengths)).astype(np.int32)
    payoffs = np.bincount(trajectory, batch.rewards)
    *per_step, _lengths, _deciders, _depths = fields(batch)
    steps = {f.name: getattr(batch, f.name)[kept] for f in per_step}
    has_steps = lengths > 0
    steps["rewards"] = np.zeros(kept.sum(), dtype=np.float32)
    steps["rewards"][lengths[has_steps].cumsum() - 1] = payoffs[has_steps]
    return NativeRNaDBatch(
        **steps,
        traj_lengths=lengths[has_steps],
        deciders=batch.deciders[has_steps],
        depths_bb=batch.depths_bb[has_steps],
    )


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
    target: PolicyFn, start: ActionSequenceTransformer, cfg: NLHERNaDConfig, *, live: bool = False
) -> PolicyFn:
    """Teach a copy of `start` to win as much as it can from copies of `target`.

    What it wins is a lower bound on how much the target can lose, since a longer or luckier
    attack might find more. A `live` attacker only leaves the target's play where the live engine
    takes its decisions from the blueprint. With an `out_dir` the attacker is saved as a checkpoint.
    """
    validate_config(cfg)
    if cfg.eta != 0.0:
        raise ValueError(f"An attacker maximizes winnings, so eta must be 0, got {cfg.eta}")
    if live and cfg.max_players == 2:
        raise ValueError(
            "The live engine searches every heads-up decision, so none can be attacked"
        )
    if live and cfg.out_dir is not None:
        raise ValueError("A live attacker plays partly like its target, so it cannot be saved")
    dev = torch.device(cfg.device)
    net = copy.deepcopy(start).to(dev)
    opt = torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    rng = np.random.default_rng(cfg.seed)
    generator = torch.Generator(dev).manual_seed(cfg.seed)
    attacker = _explore(rnad_policy(net), cfg.exploration_eps)
    if live:
        attacker = _where_live_plays_the_blueprint(attacker, target)
    for finished in range(cfg.rounds):
        batch = _attack_once(attacker, target, rng, generator, cfg)
        if live:
            batch = _drop_searched_steps(batch)
        opt.param_groups[0]["lr"] = cosine_lr(cfg, finished)
        fit_rollout(net, opt, batch, cfg, dev)
    if cfg.out_dir is not None:
        checkpoint = {"config": cfg, "state_dict": net.state_dict(), "round_idx": cfg.rounds}
        atomic_torch_save(checkpoint, Path(cfg.out_dir) / "rnad_nlhe.pt")
    trained = rnad_policy(net.eval())
    return _where_live_plays_the_blueprint(trained, target) if live else trained
