"""Regularized strategy improvement by self-play or response to a frozen opponent."""

from __future__ import annotations

import copy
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


@dataclass(frozen=True, slots=True)
class Refinement:
    traversals: int
    batch_size: int
    seed: int
    lr: float
    kl_weight: float
    mode: Literal["self-play", "response", "home-game", "attack", "defend"]
    preflop_weight: float
    adversary: str | None = None
    defense_weight: float = 1.0
    prox_weight: float = 0.0
    minibatch_size: int = 4096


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


def refine_strategy(checkpoint: Path, out: Path, cfg: Refinement, device: torch.device) -> int:
    if (cfg.mode == "defend") != bool(cfg.adversary):
        raise ValueError("--adversary must be supplied exactly for --mode defend")
    if cfg.defense_weight != 1 and cfg.mode != "defend":
        raise ValueError("--defense-weight requires --mode defend")
    if out.resolve() == checkpoint.resolve() or (
        cfg.adversary and out.resolve() == Path(cfg.adversary).resolve()
    ):
        raise ValueError("refinement requires a separate output checkpoint")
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
    frozen = anchor if cfg.mode == "attack" else None
    if cfg.adversary:
        frozen = load_policy(cfg.adversary, device=device)[0].model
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
        with torch.autocast(device.type, dtype=torch.bfloat16, enabled=amp):
            logits = model(torch.from_numpy(features).to(device))
        probs = masked_softmax(logits.float(), torch.from_numpy(masks).to(device))
        return prune_probs(probs.cpu().numpy(), PROB_CUTOFF)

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

    stats = stream_policy_rollouts(
        infer,
        update,
        num_traversals=max(1, cfg.traversals * 3 // 4) if loose else cfg.traversals,
        batch_size=cfg.batch_size,
        seed=cfg.seed,
        home_game=loose,
        frozen=partial(predict, frozen) if frozen is not None else None,
        single_opponent=cfg.mode == "defend",
    )
    if not stats["adv_samples"]:
        raise ValueError("no decisions sampled, increase --traversals")
    result = average.module if average is not None else student
    return dict(result.cpu().state_dict()), stats
