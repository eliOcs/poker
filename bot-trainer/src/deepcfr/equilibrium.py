"""Iterated Variational KL-MMD PSRO equilibrium training."""

from __future__ import annotations

import copy
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import torch

from deepcfr.native import stream_policy_rollouts
from deepcfr.policy import load_policy, policy_from_checkpoint
from deepcfr.refine import (
    OpponentPool,
    Refinement,
    apply_wave_update,
    make_predictor,
    refine_strategy,
)
from deepcfr.train_state import atomic_torch_save


@dataclass(frozen=True, slots=True)
class EquilibriumConfig:
    rounds: int = 6
    attack_traversals: int = 2_400_000
    defend_traversals: int = 4_200_000
    hu_attack_traversals: int = 0
    hu_defend_traversals: int = 0
    shorthanded_attack_traversals: int = 0
    shorthanded_defend_traversals: int = 0
    batch_size: int = 15_000
    lr: float = 5e-5
    lr_decay: float = 0.90
    attack_kl_weight: float = 0.009
    kl_base: float = 0.025
    kl_step: float = 0.003
    hu_kl_warmup: float = 0.005
    shorthanded_kl_warmup: float = 0.005
    prox_weight: float = 0.15
    self_play_floor: float = 0.35
    hu_pct: int = 0
    shorthanded_pct: int = 0
    min_stack_bb: float = 20.0
    max_stack_bb: float = 200.0
    sizing_jitter_pct: int = 25
    seed: int = 51_000


@dataclass(frozen=True, slots=True)
class _ExtraFormat:
    name: str
    hu_pct: int
    shorthanded_pct: int
    attack_traversals: int
    defend_traversals: int
    kl_warmup: float
    attack_seed_offset: int
    defend_seed_offset: int


def _ignore_round(_round_idx: int, _attack_samples: int, _defend_samples: int) -> None:
    return None


def _validate_equilibrium(cfg: EquilibriumConfig) -> None:
    for flag, atk, dfn, pct in (
        ("hu", cfg.hu_attack_traversals, cfg.hu_defend_traversals, cfg.hu_pct),
        (
            "shorthanded",
            cfg.shorthanded_attack_traversals,
            cfg.shorthanded_defend_traversals,
            cfg.shorthanded_pct,
        ),
    ):
        if (atk > 0) != (dfn > 0):
            raise ValueError(
                f"--{flag}-attack-traversals and --{flag}-defend-traversals must be set together"
            )
        if dfn > 0 and pct != 0:
            raise ValueError(f"--{flag}-pct cannot be combined with per-format {flag} equilibrium")


def _active_extra_formats(cfg: EquilibriumConfig) -> tuple[_ExtraFormat, ...]:
    extras: list[_ExtraFormat] = []
    if cfg.shorthanded_defend_traversals > 0:
        extras.append(
            _ExtraFormat(
                name="shorthanded",
                hu_pct=0,
                shorthanded_pct=100,
                attack_traversals=cfg.shorthanded_attack_traversals,
                defend_traversals=cfg.shorthanded_defend_traversals,
                kl_warmup=cfg.shorthanded_kl_warmup,
                attack_seed_offset=40_000,
                defend_seed_offset=50_000,
            )
        )
    if cfg.hu_defend_traversals > 0:
        extras.append(
            _ExtraFormat(
                name="hu",
                hu_pct=100,
                shorthanded_pct=0,
                attack_traversals=cfg.hu_attack_traversals,
                defend_traversals=cfg.hu_defend_traversals,
                kl_warmup=cfg.hu_kl_warmup,
                attack_seed_offset=20_000,
                defend_seed_offset=30_000,
            )
        )
    return tuple(extras)


def _format_kl_weight(warmup: float, round_idx: int, base_kl: float) -> float:
    if round_idx == 1:
        return warmup
    if round_idx == 2:
        return 0.5 * (warmup + base_kl)
    return base_kl


def _defend_per_format(
    checkpoint: Path,
    out: Path,
    *,
    primary: Refinement,
    extras: Sequence[tuple[str, Refinement]],
    device: torch.device,
) -> int:
    payload = torch.load(checkpoint, map_location="cpu", weights_only=True)
    policy, _ = policy_from_checkpoint(payload, device=device, mode="strategy")
    anchor = policy.model.requires_grad_(False).eval()
    student = copy.deepcopy(anchor).requires_grad_(True).train()
    prev_net = (
        copy.deepcopy(anchor).requires_grad_(False).eval() if primary.prox_weight > 0.0 else None
    )
    average = torch.optim.swa_utils.AveragedModel(student)
    use_cuda = device.type == "cuda"
    amp = use_cuda and torch.cuda.is_bf16_supported()
    optimizer = torch.optim.AdamW(student.parameters(), lr=primary.lr, fused=use_cuda)
    rng = torch.Generator(device=device).manual_seed(primary.seed)
    frozen_predict = make_predictor(device, amp=amp)
    student_predict = make_predictor(device, amp=amp, prob_cutoff=0.0)

    bs = primary.batch_size
    pool_specs: list[tuple[str, Refinement, OpponentPool, int]] = []
    for name, fmt_cfg in (("primary", primary), *extras):
        challengers = [
            load_policy(p, device=device)[0].model.requires_grad_(False).eval()
            for p in fmt_cfg.adversaries
        ]
        pool = OpponentPool(
            student,
            challengers,
            fmt_cfg.self_play_floor,
            fmt_cfg.seed,
            hu_pct=fmt_cfg.hu_pct,
            shorthanded_pct=fmt_cfg.shorthanded_pct,
        )
        waves = max(1, (fmt_cfg.traversals + bs - 1) // bs)
        pool_specs.append((name, fmt_cfg, pool, waves))

    def run_waves(pool: OpponentPool, fmt_cfg: Refinement, n_waves: int, wave_seed: int) -> int:
        def on_wave(wave: tuple[np.ndarray, np.ndarray, np.ndarray]) -> None:
            apply_wave_update(
                wave, student, anchor, prev_net, optimizer, None, fmt_cfg, device, rng, amp=amp
            )
            pool.select_next()

        def predict_opponent(f: np.ndarray, m: np.ndarray) -> np.ndarray:
            opp = pool.current_model()
            fn = student_predict if opp is student else frozen_predict
            return fn(opp, f, m)

        stats = stream_policy_rollouts(
            lambda f, m: student_predict(student, f, m),
            on_wave,
            num_traversals=n_waves * fmt_cfg.batch_size,
            batch_size=fmt_cfg.batch_size,
            seed=wave_seed,
            min_stack_bb=fmt_cfg.min_stack_bb,
            max_stack_bb=fmt_cfg.max_stack_bb,
            sizing_jitter_pct=fmt_cfg.sizing_jitter_pct,
            hu_pct=fmt_cfg.hu_pct,
            shorthanded_pct=fmt_cfg.shorthanded_pct,
            frozen=predict_opponent,
            single_opponent=True,
            on_wave_ev=pool.record_wave_ev,
        )
        return stats["adv_samples"]

    cycles = min(waves for _, _, _, waves in pool_specs)
    samples = {name: 0 for name, _, _, _ in pool_specs}
    wave_offsets = {name: 0 for name, _, _, _ in pool_specs}
    for cyc in range(cycles):
        for name, fmt_cfg, pool, waves in pool_specs:
            q, r = divmod(waves, cycles)
            n_waves = q + int(cyc < r)
            samples[name] += run_waves(
                pool, fmt_cfg, n_waves, fmt_cfg.seed + 17 * wave_offsets[name]
            )
            wave_offsets[name] += n_waves
        average.update_parameters(student)

    meta: dict[str, object] = {**asdict(primary), "adv_samples": samples["primary"]}
    for name, fmt_cfg in extras:
        meta[f"{name}_adversaries"] = fmt_cfg.adversaries
        meta[f"{name}_kl_weight"] = fmt_cfg.kl_weight
        meta[f"{name}_neurd"] = fmt_cfg.hu_pct == 0 or fmt_cfg.hu_neurd
        meta[f"{name}_adv_samples"] = samples[name]
    payload["strategy_state_dict"] = dict(average.module.cpu().state_dict())
    payload["refinement"] = meta
    atomic_torch_save(payload, out)
    return sum(samples.values())


def run_equilibrium(
    checkpoint: Path,
    out_dir: Path,
    cfg: EquilibriumConfig,
    device: torch.device,
    *,
    on_round: Callable[[int, int, int], None] = _ignore_round,
) -> Path:
    """Iterated Variational KL-MMD PSRO against a growing league of full-hand challengers."""
    _validate_equilibrium(cfg)
    out_dir.mkdir(parents=True, exist_ok=True)
    current = checkpoint
    challengers: list[str] = []
    extra_formats = _active_extra_formats(cfg)
    extra_challengers: dict[str, list[str]] = {fmt.name: [] for fmt in extra_formats}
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
                shorthanded_pct=cfg.shorthanded_pct,
                min_stack_bb=cfg.min_stack_bb,
                max_stack_bb=cfg.max_stack_bb,
                sizing_jitter_pct=cfg.sizing_jitter_pct,
            ),
            device,
        )
        challengers.append(str(challenger_path))
        round_lr = cfg.lr * (cfg.lr_decay ** (round_idx - 1))
        round_kl = cfg.kl_base + cfg.kl_step * (round_idx - 1)
        defend_cfg = Refinement(
            traversals=cfg.defend_traversals,
            batch_size=cfg.batch_size,
            seed=cfg.seed + 10_000 + 100 * round_idx,
            lr=round_lr,
            kl_weight=round_kl,
            mode="defend",
            preflop_weight=1.0,
            adversaries=tuple(challengers),
            prox_weight=cfg.prox_weight,
            self_play_floor=cfg.self_play_floor,
            hu_pct=cfg.hu_pct,
            shorthanded_pct=cfg.shorthanded_pct,
            min_stack_bb=cfg.min_stack_bb,
            max_stack_bb=cfg.max_stack_bb,
            sizing_jitter_pct=cfg.sizing_jitter_pct,
            hu_neurd=cfg.hu_pct > 0 and round_idx >= 3,
        )
        if extra_formats:
            extra_defends: list[tuple[str, Refinement]] = []
            for fmt in extra_formats:
                fmt_challenger = out_dir / f"{fmt.name}_challenger_r{round_idx:02d}.pt"
                attack_samples += refine_strategy(
                    current,
                    fmt_challenger,
                    Refinement(
                        traversals=fmt.attack_traversals,
                        batch_size=cfg.batch_size,
                        seed=cfg.seed + fmt.attack_seed_offset + 100 * round_idx,
                        lr=cfg.lr,
                        kl_weight=cfg.attack_kl_weight,
                        mode="attack",
                        preflop_weight=1.0,
                        hu_pct=fmt.hu_pct,
                        shorthanded_pct=fmt.shorthanded_pct,
                        min_stack_bb=cfg.min_stack_bb,
                        max_stack_bb=cfg.max_stack_bb,
                        sizing_jitter_pct=cfg.sizing_jitter_pct,
                    ),
                    device,
                )
                extra_challengers[fmt.name].append(str(fmt_challenger))
                extra_defends.append(
                    (
                        fmt.name,
                        Refinement(
                            traversals=fmt.defend_traversals,
                            batch_size=cfg.batch_size,
                            seed=cfg.seed + fmt.defend_seed_offset + 100 * round_idx,
                            lr=round_lr,
                            kl_weight=_format_kl_weight(fmt.kl_warmup, round_idx, round_kl),
                            mode="defend",
                            preflop_weight=1.0,
                            adversaries=tuple(extra_challengers[fmt.name]),
                            prox_weight=cfg.prox_weight,
                            self_play_floor=cfg.self_play_floor,
                            hu_pct=fmt.hu_pct,
                            shorthanded_pct=fmt.shorthanded_pct,
                            min_stack_bb=cfg.min_stack_bb,
                            max_stack_bb=cfg.max_stack_bb,
                            sizing_jitter_pct=cfg.sizing_jitter_pct,
                            hu_neurd=fmt.hu_pct > 0 and round_idx >= 3,
                        ),
                    )
                )
            defend_samples = _defend_per_format(
                current, defender_path, primary=defend_cfg, extras=extra_defends, device=device
            )
        else:
            defend_samples = refine_strategy(current, defender_path, defend_cfg, device)
        torch.cuda.empty_cache()
        on_round(round_idx, attack_samples, defend_samples)
        current = defender_path

    latest = out_dir / "latest.pt"
    payload = torch.load(current, map_location="cpu", weights_only=True)
    atomic_torch_save(payload, latest)
    return latest
