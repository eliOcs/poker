"""Regularized strategy improvement, adaptive minimax pool defense, and iterated PSRO equilibrium."""

from __future__ import annotations

import copy
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from functools import partial
from pathlib import Path
from typing import Literal

import numpy as np
import torch

from deepcfr.features import POSITION_OFFSET, STREET_OFFSET
from deepcfr.games.abstraction import ACT_CHECK_CALL
from deepcfr.games.nlhe6max_state import NUM_SEATS
from deepcfr.native import stream_policy_rollouts
from deepcfr.networks import masked_softmax
from deepcfr.offtree_eval import prune_probs
from deepcfr.policy import load_policy, policy_from_checkpoint
from deepcfr.serve import PROB_CUTOFF
from deepcfr.train_state import atomic_torch_save
from deepcfr.training_reservoirs import compute_infoset_regret_scale

_CHALLENGER_EV_MARGIN_BB100 = 1.5
_NEUTRALIZED_THRESHOLD_BB100 = 1.0
_NEUTRALIZED_SELF_WEIGHT = 0.60
_EV_EMA_ALPHA = 0.35
_SEATS_PER_DEFENDER = NUM_SEATS - 1


@dataclass(frozen=True, slots=True)
class Refinement:
    traversals: int
    batch_size: int
    seed: int
    lr: float
    kl_weight: float
    mode: Literal["self-play", "response", "home-game", "attack", "defend"]
    preflop_weight: float
    adversaries: tuple[str, ...] = ()
    defense_weight: float = 1.0
    prox_weight: float = 0.0
    self_play_floor: float = 0.0
    hu_pct: int = 0
    minibatch_size: int = 4096


@dataclass(frozen=True, slots=True)
class EquilibriumConfig:
    rounds: int = 6
    attack_traversals: int = 2_400_000
    defend_traversals: int = 4_200_000
    batch_size: int = 15_000
    lr: float = 5e-5
    lr_decay: float = 0.90
    attack_kl_weight: float = 0.009
    kl_base: float = 0.025
    kl_step: float = 0.003
    prox_weight: float = 0.15
    self_play_floor: float = 0.35
    hu_pct: int = 0
    seed: int = 51_000


def policy_loss(
    logits: torch.Tensor,
    reference_logits: torch.Tensor,
    legal: torch.Tensor,
    advantages: torch.Tensor,
    kl_weight: float,
    *,
    prev_logits: torch.Tensor | None = None,
    prox_weight: float = 0.0,
) -> torch.Tensor:
    log_p = logits.masked_fill(~legal, -1e9).log_softmax(dim=-1)
    log_ref = reference_logits.masked_fill(~legal, -1e9).log_softmax(dim=-1)
    probs = log_p.exp()
    kl = (probs * (log_p - log_ref)).sum(dim=-1)
    gain = (probs * advantages).sum(dim=-1)
    total = kl_weight * kl - gain
    if prev_logits is not None and prox_weight > 0.0:
        log_prev = prev_logits.masked_fill(~legal, -1e9).log_softmax(dim=-1)
        total = total + prox_weight * (probs * (log_p - log_prev)).sum(dim=-1)
    return total.mean()


def minimax_pool_weights(challenger_evs: Sequence[float], self_floor: float) -> list[float]:
    if not challenger_evs:
        raise ValueError("minimax_pool_weights requires at least one challenger EV")
    raw = [max(ev, 0.0) + _CHALLENGER_EV_MARGIN_BB100 for ev in challenger_evs]
    total = sum(raw)
    if self_floor <= 0.0:
        self_weight = 0.0
    elif max(challenger_evs) <= _NEUTRALIZED_THRESHOLD_BB100:
        self_weight = max(self_floor, _NEUTRALIZED_SELF_WEIGHT)
    else:
        self_weight = self_floor
    rem = 1.0 - self_weight
    return [self_weight, *(rem * score / total for score in raw)]


class OpponentPool:
    """Adaptive minimax opponent selector across self-play and frozen challengers."""

    def __init__(
        self,
        student: torch.nn.Module,
        challengers: Sequence[torch.nn.Module],
        self_floor: float,
        seed: int,
        *,
        hu_pct: int = 0,
    ) -> None:
        self._student = student
        self._challengers = challengers
        self._self_floor = self_floor
        self._rng = np.random.default_rng(seed)
        self._evs: list[float | None] = [None] * len(challengers)
        self._active_idx = 1
        hu_frac = hu_pct / 100.0
        self._ev_scale = float(_SEATS_PER_DEFENDER * 100) / (
            1.0 + float(_SEATS_PER_DEFENDER - 1) * hu_frac
        )

    def current_model(self) -> torch.nn.Module:
        return self._student if self._active_idx == 0 else self._challengers[self._active_idx - 1]

    def record_wave_ev(self, mean_root_bb: float) -> None:
        if self._active_idx == 0:
            return
        challenger_bb100 = -self._ev_scale * mean_root_bb
        slot = self._active_idx - 1
        prev = self._evs[slot]
        self._evs[slot] = (
            challenger_bb100
            if prev is None
            else (1.0 - _EV_EMA_ALPHA) * prev + _EV_EMA_ALPHA * challenger_bb100
        )

    def select_next(self) -> None:
        for idx, ev in enumerate(self._evs):
            if ev is None:
                self._active_idx = idx + 1
                return
        measured = [ev for ev in self._evs if ev is not None]
        weights = minimax_pool_weights(measured, self._self_floor)
        self._active_idx = int(self._rng.choice(len(weights), p=weights))


def _validate_refinement(checkpoint: Path, out: Path, cfg: Refinement) -> None:
    if (cfg.mode == "defend") != bool(cfg.adversaries):
        raise ValueError("--adversary must be supplied exactly for --mode defend")
    if cfg.defense_weight != 1 and cfg.mode != "defend":
        raise ValueError("--defense-weight requires --mode defend")
    if cfg.self_play_floor > 0.0 and cfg.mode != "defend":
        raise ValueError("--self-play-floor requires --mode defend")
    if cfg.self_play_floor >= 1.0:
        raise ValueError("--self-play-floor must be < 1.0")
    out_resolved = out.resolve()
    blocked = [checkpoint.resolve(), *(Path(path).resolve() for path in cfg.adversaries)]
    if out_resolved in blocked:
        raise ValueError("refinement requires a separate output checkpoint")


def refine_strategy(checkpoint: Path, out: Path, cfg: Refinement, device: torch.device) -> int:
    _validate_refinement(checkpoint, out, cfg)
    payload = torch.load(checkpoint, map_location="cpu", weights_only=True)
    policy, _ = policy_from_checkpoint(payload, device=device, mode="strategy")
    anchor = policy.model.requires_grad_(False)
    weights, stats = _train(anchor, cfg, device, loose=False)
    if cfg.mode == "home-game":
        additional, extra = _train(anchor, cfg, device, loose=True)
        for key, tensor in weights.items():
            tensor.lerp_(additional[key], 0.30)
        stats = {key: value + extra[key] for key, value in stats.items()}
    if cfg.defense_weight != 1:
        start = payload["strategy_state_dict"]
        weights = {
            key: torch.lerp(start[key], value, cfg.defense_weight) for key, value in weights.items()
        }
    payload["strategy_state_dict"] = weights
    payload["refinement"] = {**asdict(cfg), **stats}
    atomic_torch_save(payload, out)
    return stats["adv_samples"]


def _build_opponent_hooks(
    anchor: torch.nn.Module,
    student: torch.nn.Module,
    cfg: Refinement,
    device: torch.device,
    predict: Callable[[torch.nn.Module, np.ndarray, np.ndarray], np.ndarray],
) -> tuple[
    Callable[[np.ndarray, np.ndarray], np.ndarray] | None,
    OpponentPool | None,
]:
    if cfg.mode == "attack":
        return partial(predict, anchor), None
    if not cfg.adversaries:
        return None, None
    challengers = [
        load_policy(path, device=device)[0].model.requires_grad_(False).eval()
        for path in cfg.adversaries
    ]
    if len(challengers) == 1 and cfg.self_play_floor == 0.0:
        return partial(predict, challengers[0]), None
    pool = OpponentPool(student, challengers, cfg.self_play_floor, cfg.seed, hu_pct=cfg.hu_pct)
    return (lambda feats, masks: predict(pool.current_model(), feats, masks)), pool


def _apply_wave_update(
    wave: tuple[np.ndarray, np.ndarray, np.ndarray],
    student: torch.nn.Module,
    anchor: torch.nn.Module,
    prev_net: torch.nn.Module | None,
    optimizer: torch.optim.Optimizer,
    average: torch.optim.swa_utils.AveragedModel | None,
    cfg: Refinement,
    device: torch.device,
    rng: torch.Generator,
    *,
    amp: bool,
) -> None:
    features, masks, regrets = wave
    if not len(features):
        return
    if prev_net is not None:
        prev_net.load_state_dict(student.state_dict())
    scale = compute_infoset_regret_scale(features)
    x = torch.from_numpy(features).to(device)
    legal = torch.from_numpy(masks).to(device)
    advantages = torch.from_numpy(regrets / scale[:, None]).to(device)
    advantages *= 1 - (1 - cfg.preflop_weight) * x[:, STREET_OFFSET : STREET_OFFSET + 1]
    order = torch.randperm(len(x), device=device, generator=rng)
    for indices in order.split(cfg.minibatch_size):
        batch = x[indices]
        with torch.autocast(device.type, dtype=torch.bfloat16, enabled=amp):
            logits = student(batch)
            reference = anchor(batch)
            prev_logits = prev_net(batch).float() if prev_net is not None else None
        loss = policy_loss(
            logits.float(),
            reference.float(),
            legal[indices],
            advantages[indices],
            cfg.kl_weight,
            prev_logits=prev_logits,
            prox_weight=cfg.prox_weight,
        )
        optimizer.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0, error_if_nonfinite=True)
        optimizer.step()
    if average is not None:
        average.update_parameters(student)


def _train(
    anchor: torch.nn.Module, cfg: Refinement, device: torch.device, *, loose: bool
) -> tuple[dict[str, torch.Tensor], dict[str, int]]:
    student = copy.deepcopy(anchor).requires_grad_(True).train()
    prev_net = copy.deepcopy(anchor).requires_grad_(False).eval() if cfg.prox_weight > 0.0 else None
    rollout_policy = anchor if cfg.mode == "response" else student
    average = (
        None if cfg.mode in ("response", "attack") else torch.optim.swa_utils.AveragedModel(student)
    )
    use_cuda = device.type == "cuda"
    amp = use_cuda and torch.cuda.is_bf16_supported()
    optimizer = torch.optim.AdamW(student.parameters(), lr=cfg.lr, fused=use_cuda)
    rng = torch.Generator(device=device).manual_seed(cfg.seed)
    batch_number = 0

    @torch.inference_mode()
    def predict(model: torch.nn.Module, features: np.ndarray, masks: np.ndarray) -> np.ndarray:
        was_training = model.training
        model.eval()
        with torch.autocast(device.type, dtype=torch.bfloat16, enabled=amp):
            logits = model(torch.from_numpy(features).to(device))
        if was_training:
            model.train()
        probs = masked_softmax(logits.float(), torch.from_numpy(masks).to(device))
        return prune_probs(probs.cpu().numpy(), PROB_CUTOFF)

    frozen_fn, pool = _build_opponent_hooks(anchor, student, cfg, device, predict)

    def infer(features: np.ndarray, masks: np.ndarray) -> np.ndarray:
        strategy = predict(rollout_policy, features, masks)
        if loose and batch_number % 4 == 0:
            position = (batch_number // 4) % NUM_SEATS
            caller = (features[:, POSITION_OFFSET + position] > 0) & masks[:, ACT_CHECK_CALL]
            strategy[caller] *= 0.1
            strategy[caller, ACT_CHECK_CALL] += 0.9
        return strategy

    def update(wave: tuple[np.ndarray, np.ndarray, np.ndarray]) -> None:
        nonlocal batch_number
        batch_number += 1
        _apply_wave_update(
            wave, student, anchor, prev_net, optimizer, average, cfg, device, rng, amp=amp
        )
        if pool is not None:
            pool.select_next()

    stats = stream_policy_rollouts(
        infer,
        update,
        num_traversals=max(1, cfg.traversals * 3 // 4) if loose else cfg.traversals,
        batch_size=cfg.batch_size,
        seed=cfg.seed,
        home_game=loose,
        hu_pct=cfg.hu_pct,
        frozen=frozen_fn,
        single_opponent=cfg.mode == "defend",
        on_wave_ev=pool.record_wave_ev if pool is not None else None,
    )
    if not stats["adv_samples"]:
        raise ValueError("no decisions sampled, increase --traversals")
    result = average.module if average is not None else student
    return dict(result.cpu().state_dict()), stats


def _ignore_round(_round_idx: int, _attack_samples: int, _defend_samples: int) -> None:
    return None


def run_equilibrium(
    checkpoint: Path,
    out_dir: Path,
    cfg: EquilibriumConfig,
    device: torch.device,
    *,
    on_round: Callable[[int, int, int], None] = _ignore_round,
) -> Path:
    """Iterated Variational KL-MMD PSRO against a growing league of full-hand challengers."""
    out_dir.mkdir(parents=True, exist_ok=True)
    current = checkpoint
    challengers: list[str] = []
    for round_idx in range(1, cfg.rounds + 1):
        challenger_path = out_dir / f"challenger_r{round_idx:02d}.pt"
        defender_path = out_dir / f"defender_r{round_idx:02d}.pt"
        attack_samples = refine_strategy(
            current,
            challenger_path,
            Refinement(
                traversals=cfg.attack_traversals,
                batch_size=cfg.batch_size,
                seed=cfg.seed + 100 * round_idx,
                lr=cfg.lr,
                kl_weight=cfg.attack_kl_weight,
                mode="attack",
                preflop_weight=1.0,
                hu_pct=cfg.hu_pct,
            ),
            device,
        )
        challengers.append(str(challenger_path))
        defend_samples = refine_strategy(
            current,
            defender_path,
            Refinement(
                traversals=cfg.defend_traversals,
                batch_size=cfg.batch_size,
                seed=cfg.seed + 10_000 + 100 * round_idx,
                lr=cfg.lr * (cfg.lr_decay ** (round_idx - 1)),
                kl_weight=cfg.kl_base + cfg.kl_step * (round_idx - 1),
                mode="defend",
                preflop_weight=1.0,
                adversaries=tuple(challengers),
                prox_weight=cfg.prox_weight,
                self_play_floor=cfg.self_play_floor,
                hu_pct=cfg.hu_pct,
            ),
            device,
        )
        on_round(round_idx, attack_samples, defend_samples)
        current = defender_path

    latest = out_dir / "latest.pt"
    payload = torch.load(current, map_location="cpu", weights_only=True)
    atomic_torch_save(payload, latest)
    return latest
