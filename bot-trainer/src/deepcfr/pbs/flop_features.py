"""Flop-board feature extraction, 64-cluster combo bucketing, and exact 49-turn indexing."""

from __future__ import annotations

import numpy as np
import torch

from .turn_features import (
    NUM_CARDS,
    TURN_CLUSTERS,
    TURN_CTX_DIM,
    count_board_straight_connect,
    extract_street_combo_features,
)

FLOP_LIVE_CARDS = 49
FLOP_COMBOS = FLOP_LIVE_CARDS * (FLOP_LIVE_CARDS - 1) // 2  # 1176
FLOP_CLUSTERS = TURN_CLUSTERS  # 64
FLOP_CTX_DIM = TURN_CTX_DIM  # 12

_FLOP_I, _FLOP_J = np.triu_indices(FLOP_LIVE_CARDS, k=1)
_FLOP_PAIR_LUT = np.full((FLOP_LIVE_CARDS, FLOP_LIVE_CARDS), -1, dtype=np.int64)
_FLOP_PAIR_LUT[_FLOP_I, _FLOP_J] = np.arange(FLOP_COMBOS, dtype=np.int64)
_FLOP_PAIR_LUT[_FLOP_J, _FLOP_I] = np.arange(FLOP_COMBOS, dtype=np.int64)


def _build_flop_to_turn_index() -> np.ndarray:
    """Static [49, 1128] map from each turn card's canonical 1128 combos to 0..1175."""
    ti, tj = np.triu_indices(FLOP_LIVE_CARDS - 1, k=1)
    out = np.empty((FLOP_LIVE_CARDS, len(ti)), dtype=np.int64)
    for t_idx in range(FLOP_LIVE_CARDS):
        rem = np.delete(np.arange(FLOP_LIVE_CARDS, dtype=np.int64), t_idx)
        out[t_idx] = _FLOP_PAIR_LUT[rem[ti], rem[tj]]
    return out


FLOP_TO_TURN_IDX = _build_flop_to_turn_index()  # [49, 1128]
_FLOP_CARD_COMBOS = np.stack(
    [np.flatnonzero((k == _FLOP_I) | (k == _FLOP_J)) for k in range(FLOP_LIVE_CARDS)], axis=0
).astype(np.int64)  # [49, 48]


def extract_flop_board_features(board3: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Compute 8 board texture features and 64-cluster IDs for all 1,176 flop combos."""
    return extract_flop_combo_features(board3)[:2]


def extract_flop_combo_features(board3: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Compute board texture [8], cluster IDs [1176] and static combo features [1176, 14]."""
    b3 = np.asarray(board3, dtype=np.int32).reshape(-1)
    if b3.shape[0] != 3 or int(b3.min()) < 0 or int(b3.max()) >= NUM_CARDS:
        raise ValueError(f"Expected 3 valid card IDs in 0..51, got {b3.tolist()}")
    live_mask = np.ones(NUM_CARDS, dtype=bool)
    live_mask[b3] = False
    live = np.flatnonzero(live_mask).astype(np.int32)
    if live.shape[0] != FLOP_LIVE_CARDS:
        raise ValueError(f"Flop board must contain 3 distinct cards, got {b3.tolist()}")

    b_ranks, b_suits = b3 >> 2, b3 & 3
    suit_cnt = np.bincount(b_suits, minlength=4)
    rank_cnt = np.bincount(b_ranks, minlength=13)
    b_rmask = int(np.bitwise_or.reduce(1 << b_ranks))
    board_feats = np.array(
        [
            suit_cnt.max() / 3.0,
            float(suit_cnt.max() == 2),
            rank_cnt.max() / 3.0,
            float(rank_cnt.max() >= 2),
            b_ranks.max() / 12.0,
            b_ranks.min() / 12.0,
            min(count_board_straight_connect(b_rmask), 5) / 5.0,
            float(rank_cnt[12] > 0),
        ],
        dtype=np.float32,
    )
    clusters, combo_feats = extract_street_combo_features(
        b3, live, _FLOP_I, _FLOP_J, suit_cnt, b_rmask
    )
    return board_feats, clusters, combo_feats


def flop_valid_opp_mass(reach_opp: torch.Tensor) -> torch.Tensor:
    """Exact card-removal non-colliding opponent reach mass for each of the 1,176 flop combos."""
    is_1d = reach_opp.ndim == 1
    opp = reach_opp[None] if is_1d else reach_opp
    dev = opp.device
    cc = torch.as_tensor(_FLOP_CARD_COMBOS, dtype=torch.long, device=dev)
    fi = torch.as_tensor(_FLOP_I, dtype=torch.long, device=dev)
    fj = torch.as_tensor(_FLOP_J, dtype=torch.long, device=dev)
    card_sum = opp[:, cc].sum(dim=2)
    valid = opp.sum(dim=1, keepdim=True) - card_sum[:, fi] - card_sum[:, fj] + opp
    return valid[0] if is_1d else valid
