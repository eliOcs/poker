"""Deep CFR (arXiv:1811.00164) neural architectures, regret matching & CUDA-Graph training."""

from __future__ import annotations

import functools
import math
from collections.abc import Callable
from typing import Literal, override

import torch
import torch.nn as nn
import torch.nn.functional as F

from .reservoir import TrainingBuffer

LossMode = Literal["advantage", "strategy"]


class ResBlock(nn.Module):
    """Pre-LayerNorm residual MLP block."""

    def __init__(self, dim: int) -> None:
        super().__init__()
        self.norm = nn.LayerNorm(dim)
        self.fc1 = nn.Linear(dim, dim)
        self.fc2 = nn.Linear(dim, dim)

    @override
    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = F.silu(self.fc1(self.norm(x)))
        h = self.fc2(h)
        return x + h


class LeducNet(nn.Module):
    """Compact residual MLP for Leduc Hold'em Advantage & Strategy networks."""

    def __init__(self, input_dim: int, num_actions: int, hidden_dim: int = 128) -> None:
        super().__init__()
        self.in_proj = nn.Linear(input_dim, hidden_dim)
        self.block1 = ResBlock(hidden_dim)
        self.block2 = ResBlock(hidden_dim)
        self.out_norm = nn.LayerNorm(hidden_dim)
        self.head = nn.Linear(hidden_dim, num_actions)
        nn.init.zeros_(self.head.weight)
        nn.init.zeros_(self.head.bias)

    @override
    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = F.silu(self.in_proj(x))
        h = self.block2(self.block1(h))
        return self.head(self.out_norm(h))


class CardEmbeddingBranch(nn.Module):
    """Deep CFR (arXiv:1811.00164) card embedding branch.

    Each card index in 0..51 (52 = absent/padding) is embedded as the sum of
    learned rank (13), suit (4), and card (52) embeddings, summed per street
    group (hole, flop, turn, river), and passed through a projection MLP.
    """

    def __init__(self, embed_dim: int = 64) -> None:
        super().__init__()
        self.rank_emb = nn.Embedding(14, embed_dim, padding_idx=13)
        self.suit_emb = nn.Embedding(5, embed_dim, padding_idx=4)
        self.card_emb = nn.Embedding(53, embed_dim, padding_idx=52)
        self.fc1 = nn.Linear(embed_dim * 4, embed_dim * 2)
        self.fc2 = nn.Linear(embed_dim * 2, embed_dim * 2)
        self.norm = nn.LayerNorm(embed_dim * 2)

    def _embed_cards(self, card_ids: torch.Tensor) -> torch.Tensor:
        absent = card_ids == 52
        ranks = torch.where(absent, torch.full_like(card_ids, 13), card_ids // 4)
        suits = torch.where(absent, torch.full_like(card_ids, 4), card_ids % 4)
        return self.rank_emb(ranks) + self.suit_emb(suits) + self.card_emb(card_ids)

    @override
    def forward(self, card_ids: torch.Tensor) -> torch.Tensor:
        emb = self._embed_cards(card_ids)
        hole = emb[:, 0:2].sum(dim=1)
        flop = emb[:, 2:5].sum(dim=1)
        turn = emb[:, 5]
        river = emb[:, 6]
        cat = torch.cat([hole, flop, turn, river], dim=-1)
        h = F.silu(self.fc1(cat))
        return self.norm(h + F.silu(self.fc2(h)))


class NLHEDeepCFRNet(nn.Module):
    """Deep CFR network for 6-max variable-stack NLHE (arXiv:1811.00164 architecture).

    Input tensor layout: flat float32 [B, feature_dim] where the first 7 elements
    carry canonical card IDs (0..51, or 52 for undealt) and the remaining elements
    carry continuous variable-stack, pot, position, hand-structure, and action-history
    features. Keeping everything in one flat tensor makes reservoir storage and
    CUDA Graph capture completely uniform and zero-overhead.
    """

    def __init__(
        self,
        feature_dim: int,
        num_actions: int,
        hidden_dim: int = 384,
        card_embed_dim: int = 64,
        num_blocks: int = 4,
    ) -> None:
        super().__init__()
        self.feature_dim = feature_dim
        self.num_actions = num_actions
        self.hidden_dim = hidden_dim
        self.card_embed_dim = card_embed_dim
        self.num_blocks = num_blocks

        self.card_branch = CardEmbeddingBranch(embed_dim=card_embed_dim)
        bet_dim = feature_dim - 7
        self.bet_fc1 = nn.Linear(bet_dim, hidden_dim)
        self.bet_fc2 = nn.Linear(hidden_dim, hidden_dim)
        self.bet_norm = nn.LayerNorm(hidden_dim)

        self.fuse = nn.Linear(card_embed_dim * 2 + hidden_dim, hidden_dim)
        self.blocks = nn.ModuleList([ResBlock(hidden_dim) for _ in range(num_blocks)])
        self.out_norm = nn.LayerNorm(hidden_dim)
        self.head = nn.Linear(hidden_dim, num_actions)
        nn.init.zeros_(self.head.weight)
        nn.init.zeros_(self.head.bias)

    @override
    def forward(self, x: torch.Tensor) -> torch.Tensor:
        card_ids = x[:, :7].to(torch.long)
        bet_feats = x[:, 7:]
        c = self.card_branch(card_ids)
        b = F.silu(self.bet_fc1(bet_feats))
        b = self.bet_norm(b + F.silu(self.bet_fc2(b)))
        h = F.silu(self.fuse(torch.cat([c, b], dim=-1)))
        for blk in self.blocks:
            h = blk(h)
        return self.head(self.out_norm(h))


def regret_matching(advantages: torch.Tensor, legal_mask: torch.Tensor) -> torch.Tensor:
    """Deep CFR regret matching (arXiv:1811.00164 Section 3).

    - Legal actions with positive advantage get probability proportional to advantage.
    - If no legal action has positive advantage:
      - If all legal advantages are tied at zero (e.g. untrained init), play uniform.
      - Otherwise play the legal action with highest predicted advantage (1811.00164).
    """
    if not bool(legal_mask.any(dim=-1).all()):
        raise ValueError("regret_matching requires at least one legal action per row")
    if not bool(torch.isfinite(advantages[legal_mask]).all()):
        raise ValueError("regret_matching received non-finite advantage on a legal action")
    pos = torch.where(legal_mask, torch.clamp(advantages, min=0.0), torch.zeros_like(advantages))
    pos_sum = pos.sum(dim=-1, keepdim=True)
    has_pos = pos_sum > 1e-12

    masked_adv = torch.where(legal_mask, advantages, torch.full_like(advantages, float("-inf")))
    max_val = masked_adv.max(dim=-1, keepdim=True).values
    is_best = legal_mask & (advantages >= max_val - 1e-9)
    best_float = is_best.to(advantages.dtype)
    fallback = best_float / best_float.sum(dim=-1, keepdim=True)

    safe_pos_sum = torch.where(has_pos, pos_sum, torch.ones_like(pos_sum))
    probs = torch.where(has_pos, pos / safe_pos_sum, fallback)
    return probs


def masked_softmax(logits: torch.Tensor, legal_mask: torch.Tensor) -> torch.Tensor:
    """Convert raw Strategy Network logits to a valid probability distribution over legal actions."""
    if not bool(legal_mask.any(dim=-1).all()):
        raise ValueError("masked_softmax requires at least one legal action per row")
    masked = torch.where(legal_mask, logits, torch.full_like(logits, float("-inf")))
    probs = F.softmax(masked, dim=-1)
    return torch.where(legal_mask, probs, torch.zeros_like(probs))


def _build_lr_schedule(
    steps: int,
    lr: float,
    min_lr_ratio: float,
    device: torch.device,
) -> tuple[torch.Tensor, int]:
    warmup_steps = max(1, steps // 20)
    step_idx_f = torch.arange(steps, device=device, dtype=torch.float32)
    warmup_mult = torch.clamp((step_idx_f + 1.0) / float(warmup_steps), max=1.0)
    decay_frac = torch.clamp(
        (step_idx_f - float(warmup_steps)) / float(max(steps - warmup_steps, 1)),
        min=0.0,
        max=1.0,
    )
    cosine_mult = min_lr_ratio + 0.5 * (1.0 - min_lr_ratio) * (
        1.0 + torch.cos(math.pi * decay_frac)
    )
    return lr * torch.where(step_idx_f < warmup_steps, warmup_mult, cosine_mult), warmup_steps


_LossFn = Callable[[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor], torch.Tensor]


def _training_loss(
    model: nn.Module,
    feats: torch.Tensor,
    mask: torch.Tensor,
    targets: torch.Tensor,
    weights: torch.Tensor,
    *,
    loss_mode: LossMode,
    amp_bf16: bool,
) -> torch.Tensor:
    if amp_bf16:  # cuda-only
        with torch.amp.autocast("cuda", dtype=torch.bfloat16):
            out = model(feats)
        out = out.to(torch.float32)
    else:
        out = model(feats)
    norm_w = weights / torch.clamp(weights.mean(), min=1e-8)
    if loss_mode == "advantage":
        diff = torch.where(mask, out - targets, torch.zeros_like(out))
        legal_cnt = mask.to(torch.float32).sum(dim=-1)
        per_sample = (diff * diff).sum(dim=-1) / legal_cnt
        return (per_sample * norm_w).mean()
    masked_logits = torch.where(mask, out, torch.full_like(out, -1e9))
    log_probs = F.log_softmax(masked_logits, dim=-1)
    safe_lp = torch.where(mask, log_probs, torch.zeros_like(log_probs))
    per_sample = -(targets * safe_lp).sum(dim=-1)
    return (per_sample * norm_w).mean()


def _tail_start(steps: int) -> int:
    return max(0, steps - max(1, steps // 10))


def _train_with_cuda_graph(  # cuda-only
    model: nn.Module,
    buffer: TrainingBuffer,
    optimizer: torch.optim.Optimizer,
    lr_tensor: torch.Tensor,
    loss_fn: _LossFn,
    *,
    steps: int,
    batch_size: int,
    lr: float,
    min_lr_ratio: float,
    grad_clip: float,
) -> float:
    device = buffer.device
    static_feats = torch.empty((batch_size, buffer.feature_dim), dtype=torch.float32, device=device)
    static_mask = torch.empty((batch_size, buffer.num_actions), dtype=torch.bool, device=device)
    static_targets = torch.empty(
        (batch_size, buffer.num_actions), dtype=torch.float32, device=device
    )
    static_weights = torch.empty((batch_size,), dtype=torch.float32, device=device)
    static_loss = torch.zeros((), dtype=torch.float32, device=device)

    # Warmup on side stream (initializes AdamW state tensors & cuBLAS handles)
    torch.cuda.synchronize()
    s = torch.cuda.Stream()
    s.wait_stream(torch.cuda.current_stream())
    with torch.cuda.stream(s):
        for _ in range(3):
            buffer.sample_into(
                batch_size, static_feats, static_mask, static_targets, static_weights
            )
            optimizer.zero_grad(set_to_none=False)
            w_loss = loss_fn(static_feats, static_mask, static_targets, static_weights)
            w_loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), grad_clip)
            optimizer.step()
            del w_loss
    torch.cuda.current_stream().wait_stream(s)
    torch.cuda.synchronize()

    graph = torch.cuda.CUDAGraph()
    optimizer.zero_grad(set_to_none=False)
    with torch.cuda.graph(graph):
        buffer.sample_into(batch_size, static_feats, static_mask, static_targets, static_weights)
        optimizer.zero_grad(set_to_none=False)
        g_loss = loss_fn(static_feats, static_mask, static_targets, static_weights)
        g_loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), grad_clip)
        optimizer.step()
        static_loss.copy_(g_loss.detach())
    del g_loss

    lr_schedule, warmup_steps = _build_lr_schedule(steps, lr, min_lr_ratio, device)

    tail_start = _tail_start(steps)
    tail_losses: list[float] = []
    update_every = max(1, steps // 80)
    for step_idx in range(steps):
        if step_idx < warmup_steps or step_idx % update_every == 0:
            lr_tensor.copy_(lr_schedule[step_idx])
        graph.replay()
        if step_idx >= tail_start:
            tail_losses.append(float(static_loss.item()))
    return sum(tail_losses) / len(tail_losses)


def _train_eager(
    model: nn.Module,
    buffer: TrainingBuffer,
    optimizer: torch.optim.Optimizer,
    loss_fn: _LossFn,
    *,
    steps: int,
    batch_size: int,
    lr: float,
    min_lr_ratio: float,
    grad_clip: float,
) -> float:
    lr_schedule, _ = _build_lr_schedule(steps, lr, min_lr_ratio, torch.device("cpu"))
    lr_values = lr_schedule.tolist()
    tail_start = _tail_start(steps)
    tail_losses: list[float] = []
    for step_idx in range(steps):
        cur_lr = lr_values[step_idx]
        for pg in optimizer.param_groups:
            pg["lr"] = cur_lr
        feats, mask, targets, weights = buffer.sample(batch_size)
        optimizer.zero_grad()
        loss = loss_fn(feats, mask, targets, weights)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), grad_clip)
        optimizer.step()
        if step_idx >= tail_start:
            tail_losses.append(float(loss.item()))
    return sum(tail_losses) / len(tail_losses)


def train_network(
    model: nn.Module,
    buffer: TrainingBuffer,
    *,
    steps: int,
    batch_size: int,
    lr: float = 1e-3,
    min_lr_ratio: float = 0.05,
    weight_decay: float = 1e-4,
    loss_mode: LossMode = "advantage",
    grad_clip: float = 1.0,
    use_cuda_graph: bool = True,
    use_amp: bool = True,
) -> float:
    if buffer.size == 0:
        raise ValueError("Cannot train on an empty ReservoirBuffer")
    if steps <= 0:
        raise ValueError(f"steps must be positive, got {steps}")
    if not buffer.all_samples_have_legal_action():
        raise ValueError("ReservoirBuffer contains a sample with no legal actions")

    device = buffer.device
    model.to(device)
    model.train()

    is_cuda = device.type == "cuda"
    amp_bf16 = is_cuda and use_amp and torch.cuda.is_bf16_supported()
    use_capturable = use_cuda_graph and is_cuda
    lr_tensor = torch.tensor(lr, dtype=torch.float32, device=device)
    optimizer = torch.optim.AdamW(
        model.parameters(),
        lr=lr_tensor if use_capturable else lr,
        weight_decay=weight_decay,
        capturable=use_capturable,
        fused=is_cuda,
    )
    loss_fn = functools.partial(_training_loss, model, loss_mode=loss_mode, amp_bf16=amp_bf16)
    if use_capturable and steps >= 10:  # cuda-only
        return _train_with_cuda_graph(
            model,
            buffer,
            optimizer,
            lr_tensor,
            loss_fn,
            steps=steps,
            batch_size=batch_size,
            lr=lr,
            min_lr_ratio=min_lr_ratio,
            grad_clip=grad_clip,
        )
    return _train_eager(
        model,
        buffer,
        optimizer,
        loss_fn,
        steps=steps,
        batch_size=batch_size,
        lr=lr,
        min_lr_ratio=min_lr_ratio,
        grad_clip=grad_clip,
    )
