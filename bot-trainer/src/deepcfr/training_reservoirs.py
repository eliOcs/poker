from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import numpy as np
import torch

from deepcfr.features import (
    NLHE_FEATURE_DIM,
    POSITION_OFFSET,
    SCALAR_OFFSET,
    STREET_OFFSET,
)
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.nlhe_train_config import (
    NLHETrainConfig,
)
from deepcfr.reservoir import ReservoirBuffer, StratifiedReservoirBuffer
from deepcfr.train_state import (
    ReservoirStratProfile,
    StratifiedReservoir,
)

_MULTIWAY_LIVE_SEAT_THRESHOLD = 0.4


@dataclass(frozen=True, slots=True)
class _BucketShare:
    cap_ratio: float
    sample_weight: float


@dataclass(frozen=True, slots=True)
class _StratProfileSpec:
    buckets: tuple[_BucketShare, ...]
    bucket_fn: Callable[[torch.Tensor], torch.Tensor]

    @property
    def cap_ratios(self) -> tuple[float, ...]:
        return tuple(b.cap_ratio for b in self.buckets)

    @property
    def sample_weights(self) -> tuple[float, ...]:
        return tuple(b.sample_weight for b in self.buckets)


def nlhe_infoset_bucket(feats: torch.Tensor) -> torch.Tensor:
    streets = feats[:, STREET_OFFSET : STREET_OFFSET + 4].argmax(dim=-1)
    is_preflop_raised = (streets == 0) & (feats[:, SCALAR_OFFSET + 7] > 0.0)
    return torch.where(streets == 0, is_preflop_raised.to(torch.long), streets + 1)


def nlhe_infoset_bucket_v7(feats: torch.Tensor) -> torch.Tensor:
    streets = feats[:, STREET_OFFSET : STREET_OFFSET + 4].argmax(dim=-1)
    raises_norm = feats[:, SCALAR_OFFSET + 7]
    is_bb = feats[:, POSITION_OFFSET + 2] > 0.5
    pf_bucket = torch.where(
        raises_norm <= 0.125,
        torch.zeros_like(streets),
        torch.where(
            raises_norm <= 0.375,
            torch.where(is_bb, torch.full_like(streets, 1), torch.full_like(streets, 2)),
            torch.full_like(streets, 3),
        ),
    )
    return torch.where(streets == 0, pf_bucket, streets + 3)


def nlhe_infoset_bucket_v8(feats: torch.Tensor) -> torch.Tensor:
    base = nlhe_infoset_bucket_v7(feats)
    is_multiway_postflop = (base >= 4) & (
        feats[:, SCALAR_OFFSET + 8] > _MULTIWAY_LIVE_SEAT_THRESHOLD
    )
    return torch.where(is_multiway_postflop, torch.full_like(base, 7), base)


_STRAT_PROFILES: dict[ReservoirStratProfile, _StratProfileSpec] = {
    "v6": _StratProfileSpec(
        (
            _BucketShare(0.14, 0.15),
            _BucketShare(0.22, 0.20),
            _BucketShare(0.23, 0.22),
            _BucketShare(0.21, 0.22),
            _BucketShare(0.20, 0.21),
        ),
        nlhe_infoset_bucket,
    ),
    "v7": _StratProfileSpec(
        tuple(_BucketShare(w, w) for w in (0.12, 0.10, 0.10, 0.08, 0.21, 0.20, 0.19)),
        nlhe_infoset_bucket_v7,
    ),
    "v8": _StratProfileSpec(
        tuple(_BucketShare(w, w) for w in (0.12, 0.10, 0.10, 0.08, 0.19, 0.18, 0.17, 0.06)),
        nlhe_infoset_bucket_v8,
    ),
}


def _split_bucket_capacities(
    total_capacity: int,
    ratios: tuple[float, ...] = _STRAT_PROFILES["v6"].cap_ratios,
) -> tuple[int, ...]:
    num_buckets = len(ratios)
    if total_capacity < num_buckets:
        raise ValueError(
            f"stratified reservoir requires capacity >= {num_buckets}, got {total_capacity}"
        )
    caps = [max(1, round(total_capacity * r)) for r in ratios]
    while sum(caps) > total_capacity:
        largest = max(range(num_buckets), key=lambda i: caps[i])
        caps[largest] -= 1
    while sum(caps) < total_capacity:
        caps[num_buckets // 2] += 1
    return tuple(caps)


def _feature_dtype(dev: torch.device) -> torch.dtype:
    # Store features in float16 on CUDA to maximize reservoir capacity inside 8 GB VRAM
    return torch.float16 if dev.type == "cuda" else torch.float32


def make_stratified_reservoir(
    cfg: NLHETrainConfig, profile: ReservoirStratProfile, capacity: int, dev: torch.device
) -> StratifiedReservoirBuffer:
    spec = _STRAT_PROFILES[profile]
    return StratifiedReservoirBuffer(
        _split_bucket_capacities(capacity, spec.cap_ratios),
        spec.sample_weights,
        spec.bucket_fn,
        NLHE_FEATURE_DIM,
        NUM_ACTIONS,
        device=dev,
        feature_dtype=_feature_dtype(dev),
        weighted=cfg.weighted_reservoir,
    )


def make_reservoir(
    cfg: NLHETrainConfig, capacity: int, dev: torch.device
) -> ReservoirBuffer | StratifiedReservoirBuffer:
    if isinstance(cfg.storage, StratifiedReservoir):
        return make_stratified_reservoir(cfg, cfg.storage.profile, capacity, dev)
    return ReservoirBuffer(
        capacity,
        NLHE_FEATURE_DIM,
        NUM_ACTIONS,
        device=dev,
        feature_dtype=_feature_dtype(dev),
        weighted=cfg.weighted_reservoir,
    )


_FEATURE_LOG_SCALE = 5.0


def compute_infoset_regret_scale(feats_np: np.ndarray) -> np.ndarray:
    pot_bb = np.maximum(
        np.expm1(feats_np[:, SCALAR_OFFSET + 0].astype(np.float64) * _FEATURE_LOG_SCALE), 1.5
    )
    eff_bb = np.expm1(feats_np[:, SCALAR_OFFSET + 4].astype(np.float64) * _FEATURE_LOG_SCALE)
    scale = pot_bb + 0.5 * np.sqrt(pot_bb * eff_bb)
    if not np.isfinite(scale).all() or bool((scale <= 0.0).any()):
        raise ValueError("Computed non-positive or non-finite infoset regret scale")
    return scale.astype(np.float32)


def ingest_traversal_samples(
    adv_buffer: ReservoirBuffer | StratifiedReservoirBuffer,
    strat_buffer: ReservoirBuffer | StratifiedReservoirBuffer,
    adv_data: tuple[np.ndarray, np.ndarray, np.ndarray],
    strat_data: tuple[np.ndarray, np.ndarray, np.ndarray],
    adv_w: float,
    strat_w: float,
    *,
    normalize_advantages: bool,
) -> None:
    if adv_data[0].shape[0] > 0:
        adv_regrets = adv_data[2]
        if normalize_advantages:
            scale = compute_infoset_regret_scale(adv_data[0])
            adv_regrets = adv_regrets / scale[:, None]
        adv_buffer.add_batch(
            torch.from_numpy(adv_data[0]),
            torch.from_numpy(adv_data[1]),
            torch.from_numpy(adv_regrets),
            torch.full((adv_data[0].shape[0],), adv_w, dtype=torch.float32),
        )
    if strat_data[0].shape[0] > 0:
        strat_buffer.add_batch(
            torch.from_numpy(strat_data[0]),
            torch.from_numpy(strat_data[1]),
            torch.from_numpy(strat_data[2]),
            torch.full((strat_data[0].shape[0],), strat_w, dtype=torch.float32),
        )
