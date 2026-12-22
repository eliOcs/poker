"""Exact O(1081) vectorized river fold and showdown evaluators with card removal."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch
import torch.nn.functional as F

from deepcfr.games.cards import evaluate_7cards_batch

NUM_CARDS = 52
RIVER_LIVE_CARDS = 47
RIVER_CARD_COMBOS = 46
RIVER_COMBOS = RIVER_LIVE_CARDS * RIVER_CARD_COMBOS // 2  # 1081
_PAIR_I, _PAIR_J = np.triu_indices(RIVER_LIVE_CARDS, k=1)


@dataclass(frozen=True, slots=True)
class RiverBoardIndex:
    """Precomputed sorted-rank & card-removal tables for a batch of 5-card river boards."""

    batch_size: int
    device: torch.device
    sorted_to_orig: torch.Tensor  # [B, 1081]
    orig_to_sorted: torch.Tensor  # [B, 1081]
    lc0: torch.Tensor  # [B, 1081]
    lc1: torch.Tensor  # [B, 1081]
    win_end: torch.Tensor  # [B, 1081]
    lose_start: torch.Tensor  # [B, 1081]
    card_combos_flat: torch.Tensor  # [B, 47*46]
    cwe0: torch.Tensor  # [B, 1081]
    cwe1: torch.Tensor  # [B, 1081]
    cls0: torch.Tensor  # [B, 1081]
    cls1: torch.Tensor  # [B, 1081]
    ctot0: torch.Tensor  # [B, 1081]
    ctot1: torch.Tensor  # [B, 1081]
    card_prefix_mat: torch.Tensor  # [46, 47] upper-triangular prefix-sum matrix


def _build_single_board_arrays(board5: np.ndarray) -> tuple[np.ndarray, ...]:
    mask = np.ones(NUM_CARDS, dtype=bool)
    mask[board5] = False
    live = np.flatnonzero(mask).astype(np.int32)
    if live.shape[0] != RIVER_LIVE_CARDS:
        raise ValueError(f"River board must contain 5 distinct cards, got {board5.tolist()}")

    cards7 = np.empty((RIVER_COMBOS, 7), dtype=np.int32)
    cards7[:, 0], cards7[:, 1], cards7[:, 2:] = live[_PAIR_I], live[_PAIR_J], board5
    ranks = evaluate_7cards_batch(cards7)
    order = np.argsort(ranks, kind="stable").astype(np.int64)
    inv_order = np.empty(RIVER_COMBOS, dtype=np.int64)
    inv_order[order] = np.arange(RIVER_COMBOS, dtype=np.int64)

    sranks = ranks[order]
    lc0, lc1 = _PAIR_I[order].astype(np.int64), _PAIR_J[order].astype(np.int64)
    win_end = np.searchsorted(sranks, sranks, side="left").astype(np.int64)
    lose_start = np.searchsorted(sranks, sranks, side="right").astype(np.int64)

    card_combos = np.empty((RIVER_LIVE_CARDS, RIVER_CARD_COMBOS), dtype=np.int64)
    cwe0, cwe1, cls0, cls1 = np.empty((4, RIVER_COMBOS), dtype=np.int64)
    stride = RIVER_CARD_COMBOS + 1
    for k in range(RIVER_LIVE_CARDS):
        hit0, hit1 = lc0 == k, lc1 == k
        idx = np.flatnonzero(hit0 | hit1)
        card_combos[k] = idx
        cranks, base = sranks[idx], k * stride
        idx0, idx1 = np.flatnonzero(hit0), np.flatnonzero(hit1)
        cwe0[idx0] = base + np.searchsorted(cranks, sranks[idx0], side="left")
        cls0[idx0] = base + np.searchsorted(cranks, sranks[idx0], side="right")
        cwe1[idx1] = base + np.searchsorted(cranks, sranks[idx1], side="left")
        cls1[idx1] = base + np.searchsorted(cranks, sranks[idx1], side="right")
    return (
        order,
        inv_order,
        lc0,
        lc1,
        win_end,
        lose_start,
        card_combos.reshape(-1),
        cwe0,
        cwe1,
        cls0,
        cls1,
    )


def build_river_board_index(
    boards: np.ndarray | torch.Tensor, *, device: torch.device | None = None
) -> RiverBoardIndex:
    """Precompute vectorized showdown & card-removal indices for a batch of 5-card boards."""
    arr = boards.detach().cpu().numpy() if isinstance(boards, torch.Tensor) else np.asarray(boards)
    if arr.ndim != 2 or arr.shape[1] != 5 or arr.shape[0] == 0:
        raise ValueError(f"Expected boards of shape [B, 5] with B > 0, got {arr.shape}")
    if int(arr.min()) < 0 or int(arr.max()) >= NUM_CARDS:
        raise ValueError("Board card IDs must lie in 0..51")

    dev = device if device is not None else torch.device("cpu")
    parts = [_build_single_board_arrays(arr[b]) for b in range(arr.shape[0])]
    s = [torch.from_numpy(np.stack([p[i] for p in parts], axis=0)).to(dev) for i in range(11)]
    stride = RIVER_CARD_COMBOS + 1
    return RiverBoardIndex(
        batch_size=int(arr.shape[0]),
        device=dev,
        sorted_to_orig=s[0],
        orig_to_sorted=s[1],
        lc0=s[2],
        lc1=s[3],
        win_end=s[4],
        lose_start=s[5],
        card_combos_flat=s[6],
        cwe0=s[7],
        cwe1=s[8],
        cls0=s[9],
        cls1=s[10],
        ctot0=s[2] * stride + RIVER_CARD_COMBOS,
        ctot1=s[3] * stride + RIVER_CARD_COMBOS,
        card_prefix_mat=torch.triu(torch.ones((RIVER_CARD_COMBOS, stride), device=dev), diagonal=1),
    )


def eval_fold_cfv(
    index: RiverBoardIndex, opp_reach_sorted: torch.Tensor, stakes: torch.Tensor
) -> torch.Tensor:
    """Exact fold CFV [..., B, 1081] for winning `stakes` against non-colliding combos."""
    is_2d = opp_reach_sorted.ndim == 2
    opp = opp_reach_sorted[None] if is_2d else opp_reach_sorted
    st = stakes[None] if is_2d else stakes
    t_cnt, bsz = opp.shape[0], index.batch_size
    cc = index.card_combos_flat[None].expand(t_cnt, -1, -1)
    card_sum = opp.gather(2, cc).view(t_cnt, bsz, RIVER_LIVE_CARDS, RIVER_CARD_COMBOS).sum(dim=3)
    lc0, lc1 = index.lc0[None].expand(t_cnt, -1, -1), index.lc1[None].expand(t_cnt, -1, -1)
    valid = opp.sum(dim=2, keepdim=True) - card_sum.gather(2, lc0) - card_sum.gather(2, lc1) + opp
    out = st[:, :, None] * valid
    return out[0] if is_2d else out


def eval_showdown_cfv(
    index: RiverBoardIndex, opp_reach_sorted: torch.Tensor, stakes: torch.Tensor
) -> torch.Tensor:
    """Exact O(1081) showdown CFV [..., B, 1081] with exact card-removal blockers."""
    is_2d = opp_reach_sorted.ndim == 2
    opp = opp_reach_sorted[None] if is_2d else opp_reach_sorted
    st = stakes[None] if is_2d else stakes
    t_cnt, bsz = opp.shape[0], index.batch_size

    glob = F.pad(opp.cumsum(dim=2), (1, 0))
    cc = index.card_combos_flat[None].expand(t_cnt, -1, -1)
    card_r = opp.gather(2, cc).view(t_cnt, bsz, RIVER_LIVE_CARDS, RIVER_CARD_COMBOS)
    cpref = torch.matmul(card_r, index.card_prefix_mat.to(dtype=opp.dtype)).reshape(t_cnt, bsz, -1)

    def g(src: torch.Tensor, idx: torch.Tensor) -> torch.Tensor:
        return src.gather(2, idx[None].expand(t_cnt, -1, -1))

    win = g(glob, index.win_end) - g(cpref, index.cwe0) - g(cpref, index.cwe1)
    lose = (
        (glob[:, :, RIVER_COMBOS : RIVER_COMBOS + 1] - g(glob, index.lose_start))
        - (g(cpref, index.ctot0) - g(cpref, index.cls0))
        - (g(cpref, index.ctot1) - g(cpref, index.cls1))
    )
    out = st[:, :, None] * (win - lose)
    return out[0] if is_2d else out
