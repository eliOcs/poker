"""Distillation of a Deep CFR blueprint, or of several specialists, into one RNaD Transformer."""

from __future__ import annotations

import copy
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path
from typing import Literal

import numpy as np
import torch
import torch.nn.functional as F

from deepcfr.evaluator import sample_abstract_actions
from deepcfr.features import (
    HAND_BOARD_OFFSET,
    HIST_SLOTS,
    HISTORY_OFFSET,
    SCALAR_OFFSET,
    STREET_OFFSET,
)
from deepcfr.games.nlhe6max_state import FULL_RING_SEATS, NUM_SEATS
from deepcfr.games.tables import TableBatch, interleave_tables, sample_tables
from deepcfr.native.rnad_rollout import run_native_rnad_rollout
from deepcfr.networks import masked_softmax
from deepcfr.policy import DeepCFRPolicy
from deepcfr.train_state import atomic_torch_save

from .engine import masked_log_softmax
from .nlhe_trainer import (
    NLHE_REWARD_SCALE,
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

# "two-left" is flop and turn play once two players are left in the hand.
CopiedPlay = Literal["preflop", "two-left"]
MAX_EXTRA_DEALS = 100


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
    steps_per_round: int = 1
    only: CopiedPlay | None = None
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


@dataclass(frozen=True, slots=True)
class Specialist:
    """A network and the tables where it is the one to copy."""

    net: ActionSequenceTransformer
    players: tuple[int, int]
    stack_range_bb: tuple[float, float]
    tournament_share: float


# Maps infosets, their legal actions and the hands they come from to action probabilities.
_Teacher = Callable[[list[torch.Tensor], torch.Tensor, torch.Tensor], torch.Tensor]


@dataclass(frozen=True, slots=True)
class _School:
    deal: Callable[[np.random.Generator], TableBatch]
    teacher: _Teacher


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


def _blueprint_school(blueprint: DeepCFRPolicy, schedule: NLHERNaDConfig) -> _School:
    @torch.no_grad()
    def teacher(
        infosets: list[torch.Tensor], legal_mask: torch.Tensor, _hands: torch.Tensor
    ) -> torch.Tensor:
        return masked_softmax(blueprint.model(reconstruct_nlhe_features(*infosets)), legal_mask)

    return _School(lambda rng: sample_training_tables(rng, schedule), teacher)


def _specialist_school(specialists: Sequence[Specialist], hands_per_round: int) -> _School:
    """Deal every specialist as many hands, in turns, and let it teach those."""
    hands_each = -(-hands_per_round // len(specialists))

    def deal(rng: np.random.Generator) -> TableBatch:
        return interleave_tables(
            [
                sample_tables(
                    rng,
                    hands_each,
                    players=own.players,
                    stack_range_bb=own.stack_range_bb,
                    tournament_share=own.tournament_share,
                )
                for own in specialists
            ]
        )

    @torch.no_grad()
    def teacher(
        infosets: list[torch.Tensor], legal_mask: torch.Tensor, hands: torch.Tensor
    ) -> torch.Tensor:
        probs = torch.zeros(legal_mask.shape, device=legal_mask.device)
        for turn, own in enumerate(specialists):
            rows = (hands % len(specialists) == turn).nonzero().squeeze(1)
            if len(rows):
                logits, _ = forward_float32(own.net, [col[rows] for col in infosets], rows.device)
                probs[rows] = masked_softmax(logits, legal_mask[rows])
        return probs

    return _School(deal, teacher)


def _sample_teacher(
    teacher: _Teacher,
    rng: np.random.Generator,
    dev: torch.device,
    odd_seats: OddSeats,
    *views: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    *columns, deciders = views
    *infosets, mask = (torch.as_tensor(col, device=dev) for col in columns)
    probs = teacher(infosets, mask, torch.as_tensor(deciders // FULL_RING_SEATS, device=dev))
    odd_log_p = odd_seats.distort(probs.log(), mask, infosets[0], deciders)
    is_odd = torch.as_tensor(odd_seats.decide(deciders), device=dev).unsqueeze(1)
    probs = torch.where(is_odd, odd_log_p.exp() * mask, probs)
    unused_log_p = np.zeros(len(probs), dtype=np.float32)
    actions = np.array(sample_abstract_actions(probs.cpu().numpy(), rng))
    return actions, unused_log_p, unused_log_p, unused_log_p


def is_copied(only: CopiedPlay | None, state_feats: np.ndarray) -> np.ndarray:
    """Which decisions a copy of only one part of the game learns from."""
    preflop, flop, turn, _river = (
        state_feats[:, STREET_OFFSET - HAND_BOARD_OFFSET + street] == 1.0 for street in range(4)
    )
    if only == "preflop":
        return preflop
    if only == "two-left":
        players_left = state_feats[:, SCALAR_OFFSET - HAND_BOARD_OFFSET + 8] * NUM_SEATS
        return (flop | turn) & (players_left.round() == 2)
    return np.full(len(state_feats), True)


def _collect_lessons(
    school: _School, rng: np.random.Generator, cfg: RNaDDistillConfig, dev: torch.device
) -> list[torch.Tensor]:
    """Return what each decision saw, its legal actions, its hand and that hand's result."""
    tables = school.deal(rng)
    odd_seats = sample_odd_seats(rng, tables.stacks, cfg.odd_seat_share)
    batch = run_native_rnad_rollout(
        partial(_sample_teacher, school.teacher, rng, dev, odd_seats), tables, eta=0.0
    )
    final_steps = np.cumsum(batch.traj_lengths) - 1
    mc_returns = np.repeat(batch.rewards[final_steps], batch.traj_lengths)
    hands = np.repeat(batch.deciders // FULL_RING_SEATS, batch.traj_lengths)
    infoset_columns = (batch.card_ids, batch.state_feats, batch.action_tokens)
    columns = (*infoset_columns, batch.action_pad_mask, batch.legal_mask, hands, mc_returns)
    kept = is_copied(cfg.only, batch.state_feats)
    return [torch.as_tensor(col[kept], device=dev) for col in columns]


def _collect_round(
    school: _School, rng: np.random.Generator, cfg: RNaDDistillConfig, dev: torch.device
) -> list[torch.Tensor]:
    """Deal a round, and more hands if it holds too few copied decisions for its steps."""
    lessons = _collect_lessons(school, rng, cfg, dev)
    for _ in range(MAX_EXTRA_DEALS):
        if len(lessons[0]) >= cfg.steps_per_round:
            return lessons
        more = _collect_lessons(school, rng, cfg, dev)
        lessons = [torch.cat(columns) for columns in zip(lessons, more, strict=True)]
    raise ValueError(f"RNaD distill found too few {cfg.only} decisions at these tables")


def _distill_step(
    net: ActionSequenceTransformer,
    opt: torch.optim.Optimizer,
    teacher: _Teacher,
    lessons: Sequence[torch.Tensor],
    micro_batch_size: int,
) -> torch.Tensor:
    """Take one step towards the teacher's policy and its realized BB returns; return both losses."""
    num_decisions, dev = len(lessons[0]), lessons[0].device
    losses = torch.zeros(2, device=dev)
    opt.zero_grad(set_to_none=True)
    for *infosets, mask, hands, mc_return in zip(
        *(col.split(micro_batch_size) for col in lessons), strict=True
    ):
        t_probs = teacher(infosets, mask, hands)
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
    return losses


def _checkpoint_config(cfg: RNaDDistillConfig) -> NLHERNaDConfig:
    shared = ("d_model", "nhead", "num_layers", "micro_batch_size")
    shared += ("min_players", "max_players", "seed", "device")
    return NLHERNaDConfig(rounds=0, **{name: getattr(cfg, name) for name in shared})


def _validated_schedule(cfg: RNaDDistillConfig) -> NLHERNaDConfig:
    for name in ("rounds", "hands_per_round", "steps_per_round"):
        value = getattr(cfg, name)
        if type(value) is not int or value <= 0:
            raise ValueError(f"RNaD distill {name} must be a positive integer, got {value!r}")
    if not 0.0 <= cfg.odd_seat_share <= 1.0:
        raise ValueError(f"RNaD odd_seat_share must be in [0, 1], got {cfg.odd_seat_share}")
    schedule = replace(_checkpoint_config(cfg), rounds=cfg.rounds, lr=cfg.lr, min_lr=cfg.min_lr)
    schedule = replace(schedule, hands_per_round=cfg.hands_per_round)
    validate_config(schedule)
    return schedule


def distill_blueprint_to_rnad(
    blueprint: DeepCFRPolicy, cfg: RNaDDistillConfig
) -> RNaDDistillResult:
    """Fit a Transformer to what `blueprint` would do; `rnad-train` can resume from the checkpoint.

    The blueprint plays every seat, except an odd one in `odd_seat_share` of the hands. Without
    odd seats the copy never sees how the blueprint answers wild opponents.
    """
    if blueprint.mode != "strategy":
        raise ValueError(f"RNaD distillation needs a strategy blueprint, got {blueprint.mode!r}")
    schedule = _validated_schedule(cfg)
    if cfg.max_players > NUM_SEATS:
        raise ValueError(f"Deep CFR plays at most {NUM_SEATS} players, got {cfg.max_players}")
    return _distill(_blueprint_school(blueprint, schedule), cfg, schedule)


def distill_specialists_to_rnad(
    specialists: Sequence[Specialist], cfg: RNaDDistillConfig
) -> RNaDDistillResult:
    """Fit one Transformer to several, each at its own tables, which `cfg`'s players ignore."""
    counts = [count for own in specialists for count in own.players]
    cfg = replace(cfg, min_players=min(counts), max_players=max(counts))
    school = _specialist_school(specialists, cfg.hands_per_round)
    return _distill(school, cfg, _validated_schedule(cfg))


def _distill(
    school: _School, cfg: RNaDDistillConfig, schedule: NLHERNaDConfig
) -> RNaDDistillResult:
    dev = torch.device(cfg.device)
    torch.manual_seed(cfg.seed)
    net = ActionSequenceTransformer(
        d_model=cfg.d_model, nhead=cfg.nhead, num_layers=cfg.num_layers
    ).to(dev)
    opt = torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    rng = np.random.default_rng(cfg.seed)
    history: list[RNaDDistillRoundStats] = []
    for rnd in range(1, cfg.rounds + 1):
        lessons = _collect_round(school, rng, cfg, dev)
        opt.param_groups[0]["lr"] = cosine_lr(schedule, rnd - 1)
        shuffled = torch.as_tensor(rng.permutation(len(lessons[0])), device=dev)
        steps = [
            _distill_step(
                net, opt, school.teacher, [col[rows] for col in lessons], cfg.micro_batch_size
            )
            for rows in shuffled.tensor_split(cfg.steps_per_round)
        ]
        kl_loss, value_loss = torch.stack(steps).mean(dim=0).tolist()
        history.append(RNaDDistillRoundStats(rnd, kl_loss, value_loss))
    if cfg.out_dir is None:
        return RNaDDistillResult(history, net, None)
    path, weights = Path(cfg.out_dir) / "rnad_nlhe.pt", net.state_dict()
    payload = {"state_dict": weights, "reg_state_dict": weights, "round_idx": 0}
    atomic_torch_save({"config": _checkpoint_config(cfg), **payload}, path)
    return RNaDDistillResult(history, net, str(path))


def distill_recorded_play(
    start: ActionSequenceTransformer, lessons: Sequence[np.ndarray], cfg: NLHERNaDConfig
) -> ActionSequenceTransformer:
    """Teach a copy of `start` decisions that another player took, going over them `rounds` times.

    The lessons are infosets, legal actions, the player's probabilities and what it won in BB.
    """
    validate_config(cfg)
    dev = torch.device(cfg.device)
    net = copy.deepcopy(start).to(dev).train()
    opt = torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    rng = np.random.default_rng(cfg.seed)
    num_decisions = len(lessons[0])
    for finished in range(cfg.rounds):
        opt.param_groups[0]["lr"] = cosine_lr(cfg, finished)
        steps = -(-num_decisions // cfg.micro_batch_size)
        for rows in np.array_split(rng.permutation(num_decisions), steps):
            batch = [torch.as_tensor(column[rows], device=dev) for column in lessons]
            _distill_step(net, opt, lambda _seen, _legal, probs: probs, batch, len(rows))
    if cfg.out_dir is not None:
        checkpoint = {"config": cfg, "state_dict": net.state_dict(), "round_idx": 0}
        atomic_torch_save(checkpoint, Path(cfg.out_dir) / "rnad_nlhe.pt")
    return net.eval()
