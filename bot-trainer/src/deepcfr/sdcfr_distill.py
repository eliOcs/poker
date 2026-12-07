from __future__ import annotations

from collections.abc import Callable

import torch

from deepcfr.networks import NLHEDeepCFRNet, regret_matching
from deepcfr.reservoir import StratifiedReservoirBuffer
from deepcfr.train_state import DistilledCheckpoints


class DistilledBufferView:
    """Read-only view pairing a StratifiedReservoirBuffer's infosets with distilled SD-CFR targets."""

    def __init__(
        self,
        source: StratifiedReservoirBuffer,
        distilled_targets: tuple[torch.Tensor, ...],
    ) -> None:
        self._source = source
        self._targets = distilled_targets
        self.feature_dim = source.feature_dim
        self.num_actions = source.num_actions
        self.device = source.device

    @property
    def size(self) -> int:
        return self._source.size

    def all_samples_have_legal_action(self) -> bool:
        return self._source.all_samples_have_legal_action()

    @torch.no_grad()
    def sample_into(
        self,
        batch_size: int,
        out_features: torch.Tensor,
        out_mask: torch.Tensor,
        out_targets: torch.Tensor,
        out_weights: torch.Tensor,
    ) -> None:
        alloc = self._source._allocate_counts(batch_size)
        off = 0
        for b_idx, cnt in alloc:
            end = off + cnt
            bucket = self._source.buckets[b_idx]
            idx = torch.randint(0, bucket.size, (cnt,), device=self.device)
            out_features[off:end].copy_(bucket.features.index_select(0, idx))
            out_mask[off:end].copy_(bucket.legal_mask.index_select(0, idx))
            out_targets[off:end].copy_(self._targets[b_idx].index_select(0, idx))
            out_weights[off:end].fill_(1.0)
            off = end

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
def compute_sdcfr_distill_targets(
    strat_buffer: StratifiedReservoirBuffer,
    snapshots: list[tuple[float, dict[str, torch.Tensor]]],
    make_net: Callable[[], NLHEDeepCFRNet],
    device: torch.device,
    use_amp: bool,
    chunk_size: int = 16_384,
) -> tuple[torch.Tensor, ...]:
    amp_bf16 = device.type == "cuda" and use_amp and torch.cuda.is_bf16_supported()
    w_sum = sum(w for w, _ in snapshots)
    accum = tuple(
        torch.zeros((b.size, strat_buffer.num_actions), dtype=torch.float32, device=device)
        for b in strat_buffer.buckets
    )
    eval_net = make_net()
    eval_net.eval()
    for w, sd in snapshots:
        eval_net.load_state_dict(sd)
        for b_idx, bucket in enumerate(strat_buffer.buckets):
            n = bucket.size
            if n == 0:
                continue
            dst = accum[b_idx]
            for start in range(0, n, chunk_size):
                end = min(start + chunk_size, n)
                x = bucket.features[start:end].to(torch.float32)
                m = bucket.legal_mask[start:end]
                if amp_bf16:  # cuda-only
                    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                        out = eval_net(x)
                    probs = regret_matching(out.to(torch.float32), m)
                else:
                    probs = regret_matching(eval_net(x), m)
                dst[start:end].add_(probs, alpha=w / w_sum)
    return accum


def sdcfr_snapshot_iters(iterations: int, distill_cfg: DistilledCheckpoints) -> frozenset[int]:
    snapshot_iters = frozenset(
        it
        for it in range(1, iterations + 1)
        if it % distill_cfg.snapshot_every == 0 or it == iterations
    )
    if len(snapshot_iters) < 2:
        raise ValueError(
            f"SD-CFR distillation requires at least 2 snapshots across {iterations} iterations "
            f"(snapshot_every={distill_cfg.snapshot_every} yields {len(snapshot_iters)})"
        )
    return snapshot_iters
