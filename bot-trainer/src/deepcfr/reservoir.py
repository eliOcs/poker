"""GPU-resident Reservoir Sampling Buffers for Deep CFR (arXiv:1811.00164).

Implements batched Vitter Algorithm R reservoir insertion directly on GPU tensors
so Advantage (M_V) and Strategy (M_Pi) training runs with zero host-device copies.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any, Protocol

import torch


def _require_int(d: dict[str, Any], key: str) -> int:
    val = d.get(key)
    if isinstance(val, bool) or not isinstance(val, int):
        raise ValueError(f"reservoir state.{key} must be an int, got {val!r}")
    return val


def _require_tensor(d: dict[str, Any], key: str, expected_shape: tuple[int, ...]) -> torch.Tensor:
    val = d.get(key)
    if not isinstance(val, torch.Tensor) or tuple(val.shape) != expected_shape:
        raise ValueError(f"reservoir state.{key} must be a Tensor with shape {expected_shape}")
    return val


class TrainingBuffer(Protocol):
    feature_dim: int
    num_actions: int
    device: torch.device

    @property
    def size(self) -> int: ...

    def all_samples_have_legal_action(self) -> bool: ...

    def sample(
        self, batch_size: int
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]: ...

    def sample_into(
        self,
        batch_size: int,
        out_features: torch.Tensor,
        out_mask: torch.Tensor,
        out_targets: torch.Tensor,
        out_weights: torch.Tensor,
    ) -> None: ...


class ReservoirBuffer:
    """Fixed-capacity uniform or Horvitz-Thompson weighted reservoir buffer on `device`."""

    def __init__(
        self,
        capacity: int,
        feature_dim: int,
        num_actions: int,
        device: torch.device | str = "cpu",
        feature_dtype: torch.dtype = torch.float32,
        weighted: bool = False,
    ) -> None:
        if capacity <= 0:
            raise ValueError(f"capacity must be positive, got {capacity}")
        self.capacity = capacity
        self.feature_dim = feature_dim
        self.num_actions = num_actions
        self.device = torch.device(device)
        self.feature_dtype = feature_dtype
        self.weighted = weighted

        self.features = torch.empty(
            (capacity, feature_dim), dtype=feature_dtype, device=self.device
        )
        self.legal_mask = torch.empty((capacity, num_actions), dtype=torch.bool, device=self.device)
        self.targets = torch.empty((capacity, num_actions), dtype=torch.float32, device=self.device)
        self.weights = torch.empty((capacity,), dtype=torch.float32, device=self.device)

        self.size: int = 0
        self.total_seen: int = 0
        self._weight_scale: float = 1.0

    def clear(self) -> None:
        self.size = 0
        self.total_seen = 0
        self._weight_scale = 1.0

    def all_samples_have_legal_action(self) -> bool:
        return bool(self.legal_mask[: self.size].any(dim=-1).all())

    @torch.no_grad()
    def add_batch(
        self,
        features: torch.Tensor,
        legal_mask: torch.Tensor,
        targets: torch.Tensor,
        weights: torch.Tensor,
        chunk_size: int = 65_536,
    ) -> None:
        if chunk_size <= 0:
            raise ValueError(f"chunk_size must be positive, got {chunk_size}")
        total_n = int(features.shape[0])
        if (
            int(legal_mask.shape[0]) != total_n
            or int(targets.shape[0]) != total_n
            or int(weights.shape[0]) != total_n
        ):
            raise ValueError(
                f"Mismatched batch row counts: features={total_n}, legal_mask={legal_mask.shape[0]}, "
                f"targets={targets.shape[0]}, weights={weights.shape[0]}"
            )
        if total_n == 0:
            return
        if self.weighted:
            self._add_weighted_batch(features, legal_mask, targets, weights)
            return
        for start in range(0, total_n, chunk_size):
            end = min(start + chunk_size, total_n)
            self._add_uniform_chunk(
                features[start:end],
                legal_mask[start:end],
                targets[start:end],
                weights[start:end],
            )

    def _fill_unused_slots(
        self,
        feats: torch.Tensor,
        mask: torch.Tensor,
        targs: torch.Tensor,
        wts: torch.Tensor,
    ) -> int:
        take = min(int(feats.shape[0]), self.capacity - self.size)
        s = self.size
        e = s + take
        self.features[s:e] = feats[:take]
        self.legal_mask[s:e] = mask[:take]
        self.targets[s:e] = targs[:take]
        self.weights[s:e] = wts[:take] / self._weight_scale
        self.size = e
        self.total_seen += take
        return take

    @torch.no_grad()
    def _add_weighted_batch(
        self,
        features: torch.Tensor,
        legal_mask: torch.Tensor,
        targets: torch.Tensor,
        weights: torch.Tensor,
    ) -> None:
        """Unbiased Horvitz-Thompson weight-proportional reservoir replacement.

        Maintains E[sum_j (weights[j] * _weight_scale) * f(x_j)] == sum_i w_i * f(x_i)
        while evicting low-weight early samples so slot occupancy tracks cumulative weight.
        """
        wts_f64 = weights.to(dtype=torch.float64)
        if not bool(torch.isfinite(wts_f64).all()) or bool((wts_f64 <= 0.0).any()):
            raise ValueError("Weighted ReservoirBuffer requires strictly positive finite weights")

        n = int(features.shape[0])
        if self.size < self.capacity:
            take = min(n, self.capacity - self.size)
            self._fill_unused_slots(
                features[:take].to(device=self.device, dtype=self.feature_dtype, non_blocking=True),
                legal_mask[:take].to(device=self.device, dtype=torch.bool, non_blocking=True),
                targets[:take].to(device=self.device, dtype=torch.float32, non_blocking=True),
                weights[:take].to(device=self.device, dtype=torch.float32, non_blocking=True),
            )
            if take == n:
                return
            features = features[take:]
            legal_mask = legal_mask[take:]
            targets = targets[take:]
            weights = weights[take:]
            wts_f64 = wts_f64[take:]
            n -= take

        batch_weight = float(wts_f64.sum().item())
        old_weight = (
            float(self.weights[: self.size].sum(dtype=torch.float64).item()) * self._weight_scale
        )
        total_weight = old_weight + batch_weight

        if self.capacity == 1:
            replace_prob = batch_weight / total_weight
            if float(torch.rand((), device=self.device).item()) < replace_prob:
                pick_idx = int(torch.multinomial(wts_f64, 1).item())
                self.features[0] = features[pick_idx].to(
                    device=self.device, dtype=self.feature_dtype
                )
                self.legal_mask[0] = legal_mask[pick_idx].to(device=self.device, dtype=torch.bool)
                self.targets[0] = targets[pick_idx].to(device=self.device, dtype=torch.float32)
            self.weights[0] = 1.0
            self._weight_scale = total_weight
            self.total_seen += n
            return

        m_target = self.capacity * (batch_weight / total_weight)
        m = max(1, min(n, self.capacity - 1, round(m_target)))

        evict_slots = torch.randperm(self.capacity, device=self.device)[:m]
        if m == n:
            sel_feats = features
            sel_mask = legal_mask
            sel_targs = targets
            sel_wts = weights
        else:
            pick = torch.randperm(n, device=features.device)[:m]
            sel_feats = features.index_select(0, pick)
            sel_mask = legal_mask.index_select(0, pick)
            sel_targs = targets.index_select(0, pick)
            sel_wts = weights.index_select(0, pick)

        self._weight_scale *= self.capacity / float(self.capacity - m)
        new_slot_scale = (n / float(m)) / self._weight_scale

        self.features[evict_slots] = sel_feats.to(
            device=self.device, dtype=self.feature_dtype, non_blocking=True
        )
        self.legal_mask[evict_slots] = sel_mask.to(
            device=self.device, dtype=torch.bool, non_blocking=True
        )
        self.targets[evict_slots] = sel_targs.to(
            device=self.device, dtype=torch.float32, non_blocking=True
        )
        self.weights[evict_slots] = (
            sel_wts.to(device=self.device, dtype=torch.float64, non_blocking=True) * new_slot_scale
        ).to(torch.float32)
        self.total_seen += n

        mean_w = float(self.weights.mean(dtype=torch.float64).item())
        if mean_w > 1e3 or mean_w < 1e-3:
            self.weights.div_(mean_w)
            self._weight_scale *= mean_w

    @torch.no_grad()
    def _add_uniform_chunk(
        self,
        features: torch.Tensor,
        legal_mask: torch.Tensor,
        targets: torch.Tensor,
        weights: torch.Tensor,
    ) -> None:
        n = int(features.shape[0])
        if n == 0:
            return

        feats = features.to(device=self.device, dtype=self.feature_dtype, non_blocking=True)
        mask = legal_mask.to(device=self.device, dtype=torch.bool, non_blocking=True)
        targs = targets.to(device=self.device, dtype=torch.float32, non_blocking=True)
        wts = weights.to(device=self.device, dtype=torch.float32, non_blocking=True)

        if self.size < self.capacity:
            take = self._fill_unused_slots(feats, mask, targs, wts)
            if take == n:
                return
            feats = feats[take:]
            mask = mask[take:]
            targs = targs[take:]
            wts = wts[take:]
            n -= take

        stream_idx = torch.arange(
            self.total_seen + 1, self.total_seen + n + 1, device=self.device, dtype=torch.float64
        )
        rand_u = torch.rand(n, device=self.device, dtype=torch.float64)
        slots = torch.floor(rand_u * stream_idx).to(torch.long)
        keep = slots < self.capacity
        if bool(keep.any()):
            keep_slots = slots[keep]
            self.features[keep_slots] = feats[keep]
            self.legal_mask[keep_slots] = mask[keep]
            self.targets[keep_slots] = targs[keep]
            self.weights[keep_slots] = wts[keep]
        self.total_seen += n

    @torch.no_grad()
    def sample(
        self, batch_size: int
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        assert self.size > 0, "Cannot sample from an empty ReservoirBuffer"
        idx = torch.randint(0, self.size, (batch_size,), device=self.device)
        return (
            self.features.index_select(0, idx).to(torch.float32),
            self.legal_mask.index_select(0, idx),
            self.targets.index_select(0, idx),
            self.weights.index_select(0, idx),
        )

    @torch.no_grad()
    def sample_into(
        self,
        batch_size: int,
        out_features: torch.Tensor,
        out_mask: torch.Tensor,
        out_targets: torch.Tensor,
        out_weights: torch.Tensor,
    ) -> None:
        """Sample into pre-allocated static GPU tensors (CUDA Graph compatible!)."""
        idx = torch.randint(0, self.size, (batch_size,), device=self.device)
        out_features.copy_(self.features.index_select(0, idx))
        out_mask.copy_(self.legal_mask.index_select(0, idx))
        out_targets.copy_(self.targets.index_select(0, idx))
        out_weights.copy_(self.weights.index_select(0, idx))

    def state_dict(self) -> dict[str, Any]:
        n = self.size
        return {
            "kind": "reservoir",
            "capacity": self.capacity,
            "feature_dim": self.feature_dim,
            "num_actions": self.num_actions,
            "weighted": self.weighted,
            "size": n,
            "total_seen": self.total_seen,
            "weight_scale": self._weight_scale,
            "features": self.features[:n].detach().cpu().clone(),
            "legal_mask": self.legal_mask[:n].detach().cpu().clone(),
            "targets": self.targets[:n].detach().cpu().clone(),
            "weights": self.weights[:n].detach().cpu().clone(),
        }

    def _validate_state_dict(
        self, state: object
    ) -> tuple[int, int, float, torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        if not isinstance(state, dict) or state.get("kind") != "reservoir":
            raise ValueError("Expected reservoir state dict with kind='reservoir'")
        if (
            _require_int(state, "capacity"),
            _require_int(state, "feature_dim"),
            _require_int(state, "num_actions"),
            state.get("weighted"),
        ) != (
            self.capacity,
            self.feature_dim,
            self.num_actions,
            self.weighted,
        ):
            raise ValueError("reservoir state metadata does not match buffer configuration")
        size, total_seen = _require_int(state, "size"), _require_int(state, "total_seen")
        if not (0 <= size <= self.capacity) or total_seen < size:
            raise ValueError(
                f"invalid reservoir size={size} / total_seen={total_seen} for capacity={self.capacity}"
            )
        ws = state.get("weight_scale")
        if (
            isinstance(ws, bool)
            or not isinstance(ws, (int, float))
            or not math.isfinite(ws)
            or ws <= 0.0
        ):
            raise ValueError(f"weight_scale must be positive finite, got {ws!r}")
        feats = _require_tensor(state, "features", (size, self.feature_dim)).to(
            dtype=self.feature_dtype
        )
        mask = _require_tensor(state, "legal_mask", (size, self.num_actions))
        targs = _require_tensor(state, "targets", (size, self.num_actions)).to(dtype=torch.float32)
        wts = _require_tensor(state, "weights", (size,)).to(dtype=torch.float32)
        if mask.dtype != torch.bool:
            raise ValueError(f"legal_mask must have dtype bool, got {mask.dtype}")
        if size > 0 and (
            not bool(
                torch.isfinite(feats).all()
                and torch.isfinite(targs).all()
                and torch.isfinite(wts).all()
                and mask.any(dim=-1).all()
            )
            or (self.weighted and bool((wts <= 0.0).any()))
        ):
            raise ValueError(
                "saved reservoir tensors contain non-finite, illegal, or non-positive values"
            )
        return size, total_seen, float(ws), feats, mask, targs, wts

    @torch.no_grad()
    def _apply_validated_state(
        self,
        validated: tuple[int, int, float, torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor],
    ) -> None:
        size, total_seen, ws, feats, mask, targs, wts = validated
        if size > 0:
            self.features[:size].copy_(feats.to(device=self.device))
            self.legal_mask[:size].copy_(mask.to(device=self.device))
            self.targets[:size].copy_(targs.to(device=self.device))
            self.weights[:size].copy_(wts.to(device=self.device))
        self.size, self.total_seen, self._weight_scale = size, total_seen, ws

    @torch.no_grad()
    def load_state_dict(self, state: object) -> None:
        self._apply_validated_state(self._validate_state_dict(state))


class StratifiedReservoirBuffer:
    """Infoset-stratified collection of ReservoirBuffers with balanced minibatch sampling."""

    def __init__(
        self,
        bucket_capacities: tuple[int, ...],
        bucket_sample_weights: tuple[float, ...],
        bucket_fn: Callable[[torch.Tensor], torch.Tensor],
        feature_dim: int,
        num_actions: int,
        device: torch.device | str = "cpu",
        feature_dtype: torch.dtype = torch.float32,
        weighted: bool = True,
    ) -> None:
        if not bucket_capacities or len(bucket_capacities) != len(bucket_sample_weights):
            raise ValueError(
                "bucket_capacities and bucket_sample_weights must be non-empty and equal length"
            )
        if any(w <= 0.0 for w in bucket_sample_weights):
            raise ValueError("bucket_sample_weights must be strictly positive")
        self.feature_dim = feature_dim
        self.num_actions = num_actions
        self.device = torch.device(device)
        self.feature_dtype = feature_dtype
        self._bucket_fn = bucket_fn
        total_w = sum(bucket_sample_weights)
        self._bucket_sample_weights = tuple(w / total_w for w in bucket_sample_weights)
        self.buckets = tuple(
            ReservoirBuffer(
                cap,
                feature_dim,
                num_actions,
                device=self.device,
                feature_dtype=feature_dtype,
                weighted=weighted,
            )
            for cap in bucket_capacities
        )

    @property
    def size(self) -> int:
        return sum(b.size for b in self.buckets)

    def clear(self) -> None:
        for b in self.buckets:
            b.clear()

    def all_samples_have_legal_action(self) -> bool:
        return all(b.all_samples_have_legal_action() for b in self.buckets if b.size > 0)

    @torch.no_grad()
    def add_batch(
        self,
        features: torch.Tensor,
        legal_mask: torch.Tensor,
        targets: torch.Tensor,
        weights: torch.Tensor,
    ) -> None:
        total_n = int(features.shape[0])
        if (
            int(legal_mask.shape[0]) != total_n
            or int(targets.shape[0]) != total_n
            or int(weights.shape[0]) != total_n
        ):
            raise ValueError(
                f"Mismatched batch row counts: features={total_n}, legal_mask={legal_mask.shape[0]}, "
                f"targets={targets.shape[0]}, weights={weights.shape[0]}"
            )
        if total_n == 0:
            return
        bucket_ids = self._bucket_fn(features)
        num_b = len(self.buckets)
        if bucket_ids.ndim != 1 or int(bucket_ids.shape[0]) != total_n:
            raise ValueError(
                f"bucket_fn must return a 1D tensor of length {total_n}, got {tuple(bucket_ids.shape)}"
            )
        if bucket_ids.is_floating_point() or bucket_ids.dtype == torch.bool:
            raise ValueError(f"bucket_fn must return integer bucket IDs, got {bucket_ids.dtype}")
        if bool(((bucket_ids < 0) | (bucket_ids >= num_b)).any()):
            raise ValueError(f"bucket_fn returned out-of-range bucket id (expected 0..{num_b - 1})")
        for idx, buf in enumerate(self.buckets):
            sel = bucket_ids == idx
            if bool(sel.any()):
                buf.add_batch(features[sel], legal_mask[sel], targets[sel], weights[sel])

    def _allocate_counts(self, batch_size: int) -> list[tuple[int, int]]:
        active = [
            (i, self._bucket_sample_weights[i]) for i, b in enumerate(self.buckets) if b.size > 0
        ]
        if not active:
            raise ValueError("Cannot sample from an empty StratifiedReservoirBuffer")
        w_sum = sum(w for _, w in active)
        raw = [(i, batch_size * (w / w_sum)) for i, w in active]
        counts = [[i, int(val)] for i, val in raw]
        rem = batch_size - sum(c for _, c in counts)
        fracs = sorted(
            range(len(counts)),
            key=lambda k: raw[k][1] - counts[k][1],
            reverse=True,
        )
        for k in range(rem):
            counts[fracs[k]][1] += 1
        return [(i, c) for i, c in counts if c > 0]

    @torch.no_grad()
    def sample(
        self, batch_size: int
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        out_f = torch.empty((batch_size, self.feature_dim), dtype=torch.float32, device=self.device)
        out_m = torch.empty((batch_size, self.num_actions), dtype=torch.bool, device=self.device)
        out_t = torch.empty((batch_size, self.num_actions), dtype=torch.float32, device=self.device)
        out_w = torch.empty((batch_size,), dtype=torch.float32, device=self.device)
        self.sample_into(batch_size, out_f, out_m, out_t, out_w)
        return out_f, out_m, out_t, out_w

    @torch.no_grad()
    def sample_into(
        self,
        batch_size: int,
        out_features: torch.Tensor,
        out_mask: torch.Tensor,
        out_targets: torch.Tensor,
        out_weights: torch.Tensor,
    ) -> None:
        alloc = self._allocate_counts(batch_size)
        off = 0
        for b_idx, cnt in alloc:
            end = off + cnt
            self.buckets[b_idx].sample_into(
                cnt,
                out_features[off:end],
                out_mask[off:end],
                out_targets[off:end],
                out_weights[off:end],
            )
            w_slice = out_weights[off:end]
            w_slice.div_(torch.clamp(w_slice.mean(), min=1e-8))
            off = end

    def state_dict(self) -> dict[str, Any]:
        return {"kind": "stratified", "buckets": [b.state_dict() for b in self.buckets]}

    @torch.no_grad()
    def load_state_dict(self, state: object) -> None:
        if not isinstance(state, dict) or state.get("kind") != "stratified":
            raise ValueError("Expected stratified reservoir state dict with kind='stratified'")
        raw_buckets = state.get("buckets")
        if not isinstance(raw_buckets, list) or len(raw_buckets) != len(self.buckets):
            raise ValueError(f"Expected {len(self.buckets)} reservoir buckets")
        validated = [
            buf._validate_state_dict(b_state)
            for buf, b_state in zip(self.buckets, raw_buckets, strict=True)
        ]
        for buf, item in zip(self.buckets, validated, strict=True):
            buf._apply_validated_state(item)
