"""Warm-start distillation of a Deep CFR blueprint into an RNaD ActionSequenceTransformer."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from deepcfr.evaluator import sample_abstract_actions
from deepcfr.features import HAND_BOARD_OFFSET, HIST_SLOTS, HISTORY_OFFSET
from deepcfr.games.nlhe6max_state import BIG_BLIND, NUM_SEATS
from deepcfr.games.tables import TableBatch
from deepcfr.native.rnad_rollout import run_native_rnad_rollout
from deepcfr.networks import masked_softmax
from deepcfr.policy import DeepCFRPolicy
from deepcfr.train_state import atomic_torch_save

from .engine import masked_log_softmax
from .nlhe_trainer import (
    NLHE_REWARD_SCALE,
    Coach,
    NLHERNaDConfig,
    cosine_lr,
    forward_float32,
    sample_training_tables,
    validate_config,
)
from .odd_seats import OddSeats, sample_odd_seats
from .transformer import (
    ACTION_TOKEN_DIM,
    SIX_MAX_ACTION_TOKEN_DIM,
    SIX_MAX_STATE_FEAT_DIM,
    ActionSequenceTransformer,
)


@dataclass(frozen=True, slots=True)
class RNaDDistillConfig:
    rounds: int = 100
    hands_per_round: int = 1024
    min_players: int = 2
    max_players: int = 6
    d_model: int = 256
    nhead: int = 8
    num_layers: int = 4
    micro_batch_size: int = 2048
    lr: float = 1e-3
    min_lr: float = 1e-4
    odd_seat_share: float = 0.0
    seed: int = 42
    device: str = "cpu"
    out_dir: str | None = None


@dataclass(frozen=True, slots=True)
class RNaDDistillRoundStats:
    round_idx: int
    kl_loss: float
    value_loss: float


@dataclass(frozen=True, slots=True)
class RNaDDistillResult:
    history: list[RNaDDistillRoundStats]
    net: ActionSequenceTransformer
    checkpoint_path: str | None


def reconstruct_nlhe_features(
    card_ids: torch.Tensor,
    state_feats: torch.Tensor,
    action_tokens: torch.Tensor,
    action_pad_mask: torch.Tensor,
) -> torch.Tensor:
    """Rebuild the `[B, NLHE_FEATURE_DIM]` Deep CFR features of 6-seat infosets from sequences."""
    num_actions = (~action_pad_mask).sum(dim=1, keepdim=True)
    oldest = (num_actions - HIST_SLOTS).clamp(min=0)
    slots = oldest + torch.arange(HIST_SLOTS, device=oldest.device)
    recent = action_tokens.gather(1, slots.unsqueeze(-1).expand(-1, -1, ACTION_TOKEN_DIM))
    six_max_recent = recent[..., :SIX_MAX_ACTION_TOKEN_DIM]
    seat, street, _fold, kind_and_amount, pot_ratio = six_max_recent.split(
        [NUM_SEATS, 4, 1, 4, 1], dim=-1
    )
    rel_seat = seat.argmax(-1, keepdim=True) / (NUM_SEATS - 1)
    street_frac = street.argmax(-1, keepdim=True) / 3.0
    capped_pot_ratio = (pot_ratio * 4.0).clamp(max=3.0) / 3.0
    history = torch.cat([rel_seat, street_frac, kind_and_amount, capped_pot_ratio], dim=-1)
    six_max_state = state_feats[:, :SIX_MAX_STATE_FEAT_DIM]
    before, after = six_max_state.tensor_split([HISTORY_OFFSET - HAND_BOARD_OFFSET], dim=1)
    return torch.cat([card_ids.float(), before, history.flatten(1), after], dim=1)


@torch.no_grad()
def _teacher_probs(
    blueprint: DeepCFRPolicy, infosets: list[torch.Tensor], legal_mask: torch.Tensor
) -> torch.Tensor:
    return masked_softmax(blueprint.model(reconstruct_nlhe_features(*infosets)), legal_mask)


def _sample_teacher(
    blueprint: DeepCFRPolicy,
    rng: np.random.Generator,
    dev: torch.device,
    odd_seats: OddSeats,
    *views: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    *columns, deciders = views
    *infosets, mask = (torch.as_tensor(col, device=dev) for col in columns)
    probs = _teacher_probs(blueprint, infosets, mask)
    odd_log_p = odd_seats.distort(probs.log(), mask, infosets[0], deciders)
    is_odd = torch.as_tensor(odd_seats.decide(deciders), device=dev).unsqueeze(1)
    probs = torch.where(is_odd, odd_log_p.exp() * mask, probs)
    unused_log_p = np.zeros(len(probs), dtype=np.float32)
    actions = np.array(sample_abstract_actions(probs.cpu().numpy(), rng))
    return actions, unused_log_p, unused_log_p, unused_log_p


def _require_strategy(blueprint: DeepCFRPolicy) -> None:
    if blueprint.mode != "strategy":
        raise ValueError(f"RNaD distillation needs a strategy blueprint, got {blueprint.mode!r}")


def _collect_lessons(
    blueprint: DeepCFRPolicy,
    tables: TableBatch,
    rng: np.random.Generator,
    odd_seat_share: float,
    dev: torch.device,
) -> list[torch.Tensor]:
    """Play the blueprint; return what each decision saw, its legal actions and its hand's result."""
    odd_seats = sample_odd_seats(rng, tables.stacks, odd_seat_share)
    batch = run_native_rnad_rollout(
        partial(_sample_teacher, blueprint, rng, dev, odd_seats), tables, eta=0.0
    )
    final_steps = np.cumsum(batch.traj_lengths) - 1
    mc_returns = np.repeat(batch.rewards[final_steps], batch.traj_lengths)
    infoset_columns = (batch.card_ids, batch.state_feats, batch.action_tokens)
    columns = (*infoset_columns, batch.action_pad_mask, batch.legal_mask, mc_returns)
    return [torch.as_tensor(col, device=dev) for col in columns]


def _distill_update(
    net: ActionSequenceTransformer,
    opt: torch.optim.Optimizer,
    blueprint: DeepCFRPolicy,
    lessons: Sequence[torch.Tensor],
    micro_batch_size: int,
) -> tuple[float, float]:
    """Take one full-batch step towards the teacher's policy and its realized BB returns."""
    num_decisions, dev = len(lessons[0]), lessons[0].device
    losses = torch.zeros(2, device=dev)
    opt.zero_grad(set_to_none=True)
    for *infosets, mask, mc_return in zip(
        *(col.split(micro_batch_size) for col in lessons), strict=True
    ):
        t_probs = _teacher_probs(blueprint, infosets, mask)
        logits, values = forward_float32(net, infosets, dev)
        share = len(mask) / num_decisions
        t_log_p = torch.where(t_probs > 0, torch.log(t_probs.clamp(min=1e-12)), 0.0)
        student_log_p = masked_log_softmax(logits, mask)
        kl_loss = (t_probs * (t_log_p - student_log_p)).sum(dim=-1).mean() * share
        value_error = F.mse_loss(values / NLHE_REWARD_SCALE, mc_return / NLHE_REWARD_SCALE)
        value_loss = 0.5 * value_error * share
        (kl_loss + value_loss).backward()
        losses += torch.stack((kl_loss, value_loss)).detach()
    torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0)
    opt.step()
    return float(losses[0].item()), float(losses[1].item())


def _blueprint_knows(tables: TableBatch) -> np.ndarray:
    """Pick cash tables of four to six players with at least 5 BB each.

    Self-play does better with three players, and the live engine plays two by search.
    """
    seated = tables.stacks > 0
    players = seated.sum(axis=1)
    shortest = np.where(seated, tables.stacks, np.inf).min(axis=1)
    for_chips = ~tables.prizes.any(axis=1)
    return for_chips & (players >= 4) & (players <= NUM_SEATS) & (shortest >= 5 * BIG_BLIND)


def blueprint_coach(blueprint: DeepCFRPolicy, cfg: NLHERNaDConfig) -> Coach:
    """Teach what a Deep CFR blueprint would do at the tables it plays well."""
    _require_strategy(blueprint)
    rng = np.random.default_rng([cfg.seed, 1])
    dev = torch.device(cfg.device)

    def teach(
        net: ActionSequenceTransformer, opt: torch.optim.Optimizer, tables: TableBatch
    ) -> None:
        lessons = _collect_lessons(blueprint, tables, rng, cfg.odd_seat_share, dev)
        shuffled = torch.as_tensor(rng.permutation(len(lessons[0])), device=dev)
        for rows in shuffled.split(cfg.micro_batch_size):
            part = [column[rows] for column in lessons]
            _distill_update(net, opt, blueprint, part, cfg.micro_batch_size)

    return Coach(_blueprint_knows, teach)


def _checkpoint_config(cfg: RNaDDistillConfig) -> NLHERNaDConfig:
    shared = ("d_model", "nhead", "num_layers", "micro_batch_size")
    shared += ("min_players", "max_players", "odd_seat_share", "seed", "device")
    return NLHERNaDConfig(rounds=0, **{name: getattr(cfg, name) for name in shared})


def _validated_schedule(cfg: RNaDDistillConfig) -> NLHERNaDConfig:
    for name in ("rounds", "hands_per_round"):
        value = getattr(cfg, name)
        if type(value) is not int or value <= 0:
            raise ValueError(f"RNaD distill {name} must be a positive integer, got {value!r}")
    schedule = replace(_checkpoint_config(cfg), rounds=cfg.rounds, lr=cfg.lr, min_lr=cfg.min_lr)
    schedule = replace(schedule, hands_per_round=cfg.hands_per_round)
    validate_config(schedule)
    if cfg.max_players > NUM_SEATS:
        raise ValueError(f"Deep CFR plays at most {NUM_SEATS} players, got {cfg.max_players}")
    return schedule


def distill_blueprint_to_rnad(
    blueprint: DeepCFRPolicy, cfg: RNaDDistillConfig
) -> RNaDDistillResult:
    """Fit a Transformer to what `blueprint` would do; `rnad-train` can resume from the checkpoint.

    The blueprint plays every seat, except an odd one in `odd_seat_share` of the hands. Without
    odd seats the copy never sees how the blueprint answers wild opponents.
    """
    _require_strategy(blueprint)
    schedule = _validated_schedule(cfg)
    dev = torch.device(cfg.device)
    torch.manual_seed(cfg.seed)
    net = ActionSequenceTransformer(
        d_model=cfg.d_model, nhead=cfg.nhead, num_layers=cfg.num_layers
    ).to(dev)
    opt = torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    rng = np.random.default_rng(cfg.seed)
    history: list[RNaDDistillRoundStats] = []
    for rnd in range(1, cfg.rounds + 1):
        tables = sample_training_tables(rng, schedule)
        lessons = _collect_lessons(blueprint, tables, rng, cfg.odd_seat_share, dev)
        opt.param_groups[0]["lr"] = cosine_lr(schedule, rnd - 1)
        losses = _distill_update(net, opt, blueprint, lessons, cfg.micro_batch_size)
        history.append(RNaDDistillRoundStats(rnd, *losses))
    if cfg.out_dir is None:
        return RNaDDistillResult(history, net, None)
    path, weights = Path(cfg.out_dir) / "rnad_nlhe.pt", net.state_dict()
    payload = {"state_dict": weights, "reg_state_dict": weights, "round_idx": 0}
    atomic_torch_save({"config": _checkpoint_config(cfg), **payload}, path)
    return RNaDDistillResult(history, net, str(path))
