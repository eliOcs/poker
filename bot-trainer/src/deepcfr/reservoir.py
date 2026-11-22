"""GPU-resident Reservoir Sampling Buffers for Deep CFR (arXiv:1811.00164).

Implements batched Vitter Algorithm R reservoir insertion directly on GPU tensors
so Advantage (M_V) and Strategy (M_Pi) training runs with zero host-device copies.
"""

from __future__ import annotations

import torch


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

        self.features = torch.empty((capacity, feature_dim), dtype=feature_dtype, device=self.device)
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
        old_weight = float(self.weights[: self.size].sum(dtype=torch.float64).item()) * self._weight_scale
        total_weight = old_weight + batch_weight

        if self.capacity == 1:
            replace_prob = batch_weight / total_weight
            if float(torch.rand((), device=self.device).item()) < replace_prob:
                pick_idx = int(torch.multinomial(wts_f64, 1).item())
                self.features[0] = features[pick_idx].to(device=self.device, dtype=self.feature_dtype)
                self.legal_mask[0] = legal_mask[pick_idx].to(device=self.device, dtype=torch.bool)
                self.targets[0] = targets[pick_idx].to(device=self.device, dtype=torch.float32)
            self.weights[0] = 1.0
            self._weight_scale = total_weight
            self.total_seen += n
            return

        m_target = self.capacity * (batch_weight / total_weight)
        m = max(1, min(n, self.capacity - 1, int(round(m_target))))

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

        self.features[evict_slots] = sel_feats.to(device=self.device, dtype=self.feature_dtype, non_blocking=True)
        self.legal_mask[evict_slots] = sel_mask.to(device=self.device, dtype=torch.bool, non_blocking=True)
        self.targets[evict_slots] = sel_targs.to(device=self.device, dtype=torch.float32, non_blocking=True)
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
