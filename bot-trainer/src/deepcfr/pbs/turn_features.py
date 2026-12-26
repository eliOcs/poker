"""Turn-board feature extraction, 64-cluster combo bucketing, and exact 48-river indexing."""

from __future__ import annotations

from functools import lru_cache

import numpy as np
import torch

from deepcfr.games.cards import evaluate_5to7_batch

NUM_CARDS = 52
TURN_LIVE_CARDS = 48
TURN_COMBOS = TURN_LIVE_CARDS * (TURN_LIVE_CARDS - 1) // 2  # 1128
TURN_STRENGTH_BINS = 16
TURN_DRAW_CLASSES = 4
TURN_CLUSTERS = TURN_STRENGTH_BINS * TURN_DRAW_CLASSES  # 64
TURN_CTX_DIM = 12  # 8 board texture + 4 SPR features
COMBO_STATIC_FEAT_DIM = 14
COMBO_DYN_BLOCKER_DIM = 5

_TURN_I, _TURN_J = np.triu_indices(TURN_LIVE_CARDS, k=1)
_TURN_PAIR_LUT = np.full((TURN_LIVE_CARDS, TURN_LIVE_CARDS), -1, dtype=np.int64)
_TURN_PAIR_LUT[_TURN_I, _TURN_J] = np.arange(TURN_COMBOS, dtype=np.int64)
_TURN_PAIR_LUT[_TURN_J, _TURN_I] = np.arange(TURN_COMBOS, dtype=np.int64)


def _build_turn_to_river_index() -> np.ndarray:
    """Static [48, 1081] map from each river card's canonical 1081 combos to 0..1127."""
    ri, rj = np.triu_indices(TURN_LIVE_CARDS - 1, k=1)
    out = np.empty((TURN_LIVE_CARDS, len(ri)), dtype=np.int64)
    for r_idx in range(TURN_LIVE_CARDS):
        rem = np.delete(np.arange(TURN_LIVE_CARDS, dtype=np.int64), r_idx)
        out[r_idx] = _TURN_PAIR_LUT[rem[ri], rem[rj]]
    return out


TURN_TO_RIVER_IDX = _build_turn_to_river_index()  # [48, 1081]
_TURN_CARD_COMBOS = np.stack(
    [np.flatnonzero((k == _TURN_I) | (k == _TURN_J)) for k in range(TURN_LIVE_CARDS)], axis=0
).astype(np.int64)  # [48, 47]
_STRAIGHT_MASKS = np.array([(0b11111 << s) for s in range(9)] + [0b1000000001111], dtype=np.int32)


def encode_spr_features(spr: float | np.ndarray) -> np.ndarray:
    """Encode positive SPR into 4 smooth bounded scalars (mirrored in Node.js)."""
    s = np.asarray(spr, dtype=np.float32)
    return np.stack(
        [np.log1p(s) / 3.5, s / (1.0 + s), 1.0 / (1.0 + s), np.minimum(s, 20.0) / 20.0], axis=-1
    ).astype(np.float32)


def extract_street_combo_features(
    board: np.ndarray,
    live: np.ndarray,
    pair_i: np.ndarray,
    pair_j: np.ndarray,
    suit_cnt: np.ndarray,
    b_rmask: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Compute 64-cluster IDs [N] and static per-combo features [N, 14] for flop/turn."""
    live_n = int(live.shape[0])
    n_combos = int(pair_i.shape[0])
    c0, c1 = live[pair_i], live[pair_j]
    cards = np.empty((n_combos, 2 + int(board.shape[0])), dtype=np.int32)
    cards[:, 0], cards[:, 1], cards[:, 2:] = c0, c1, board
    scores = evaluate_5to7_batch(cards)

    order = np.argsort(scores, kind="stable")
    s_scores = scores[order]
    s_i, s_j = pair_i[order], pair_j[order]
    hs = np.empty(n_combos, dtype=np.float32)
    card_pref = np.zeros(live_n, dtype=np.int32)
    denom = float((live_n - 2) * (live_n - 3) // 2)
    pos = 0
    while pos < n_combos:
        sc = int(s_scores[pos])
        end = pos + 1
        while end < n_combos and int(s_scores[end]) == sc:
            end += 1
        g_size = end - pos
        gi, gj = s_i[pos:end], s_j[pos:end]
        g_card = np.bincount(gi, minlength=live_n) + np.bincount(gj, minlength=live_n)
        wins = pos - card_pref[gi] - card_pref[gj]
        ties = g_size - 1 - (g_card[gi] - 1) - (g_card[gj] - 1)
        hs[order[pos:end]] = (wins + 0.5 * ties) / denom
        card_pref += g_card
        pos = end

    s0, s1 = c0 & 3, c1 & 3
    r0, r1 = c0 >> 2, c1 >> 2
    same_s = s0 == s1
    fd0 = (suit_cnt[s0] + 1 + same_s.astype(np.int32)) == 4
    fd1 = (~same_s) & ((suit_cnt[s1] + 1) == 4)
    has_fd = fd0 | fd1
    nut_fd = (fd0 & ((r0 >= 11) | (same_s & (r1 >= 11)))) | (fd1 & (r1 >= 11))
    combo_rmask = b_rmask | (1 << r0) | (1 << r1)
    sd_hits = np.sum(np.bitwise_count(combo_rmask[:, None] & _STRAIGHT_MASKS[None, :]) == 4, axis=1)
    has_sd = (scores >> 20 < 4) & (sd_hits >= 1)

    draw_cls = np.zeros(n_combos, dtype=np.int64)
    draw_cls[has_sd & (~has_fd)] = 1
    draw_cls[has_fd & (~has_sd) & (~nut_fd)] = 2
    draw_cls[has_fd & (has_sd | nut_fd)] = 3
    hs_bin = np.clip((hs * TURN_STRENGTH_BINS).astype(np.int64), 0, TURN_STRENGTH_BINS - 1)
    clusters = hs_bin * TURN_DRAW_CLASSES + draw_cls

    category = scores >> 20
    b_max = int((board >> 2).max())
    dom_suit = int(np.argmax(suit_cnt))
    dom_r = np.maximum(
        np.where(s0 == dom_suit, (r0 + 1) / 13.0, 0.0),
        np.where(s1 == dom_suit, (r1 + 1) / 13.0, 0.0),
    ) * float(suit_cnt[dom_suit] >= 2)
    # Column order is the Node.js inference contract.
    combo_feats = np.stack(
        [
            hs,
            (hs * 16.0 - np.floor(np.minimum(hs * 16.0, 15.0))) - 0.5,
            hs * hs,
            category / 8.0,
            r0 == r1,
            same_s,
            np.maximum(r0, r1) / 12.0,
            np.minimum(r0, r1) / 12.0,
            has_fd,
            nut_fd,
            np.where(category < 4, np.minimum(sd_hits, 2) / 2.0, 0.0),
            dom_r,
            ((r0 > b_max).astype(np.int32) + (r1 > b_max)) * 0.5,
            (r0 == b_max) | (r1 == b_max),
        ],
        axis=1,
    ).astype(np.float32)
    return clusters, combo_feats


def count_board_straight_connect(b_rmask: int) -> int:
    """Count 5-card straight windows with at least 3 ranks present on the board."""
    return int(np.sum(np.bitwise_count(_STRAIGHT_MASKS & b_rmask) >= 3))


def extract_turn_board_features(board4: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Compute 8 board texture features and 64-cluster IDs for all 1,128 turn combos."""
    return extract_turn_combo_features(board4)[:2]


def extract_turn_combo_features(board4: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Compute board texture [8], cluster IDs [1128] and static combo features [1128, 14]."""
    b4 = np.asarray(board4, dtype=np.int32).reshape(-1)
    if b4.shape[0] != 4 or int(b4.min()) < 0 or int(b4.max()) >= NUM_CARDS:
        raise ValueError(f"Expected 4 valid card IDs in 0..51, got {b4.tolist()}")
    live_mask = np.ones(NUM_CARDS, dtype=bool)
    live_mask[b4] = False
    live = np.flatnonzero(live_mask).astype(np.int32)
    if live.shape[0] != TURN_LIVE_CARDS:
        raise ValueError(f"Turn board must contain 4 distinct cards, got {b4.tolist()}")

    b_ranks, b_suits = b4 >> 2, b4 & 3
    suit_cnt = np.bincount(b_suits, minlength=4)
    rank_cnt = np.bincount(b_ranks, minlength=13)
    b_rmask = int(np.bitwise_or.reduce(1 << b_ranks))
    board_feats = np.array(
        [
            suit_cnt.max() / 4.0,
            float(np.sum(suit_cnt >= 2) >= 2),
            rank_cnt.max() / 4.0,
            float(np.sum(rank_cnt >= 2) >= 2),
            b_ranks.max() / 12.0,
            b_ranks.min() / 12.0,
            min(count_board_straight_connect(b_rmask), 5) / 5.0,
            float(rank_cnt[12] > 0),
        ],
        dtype=np.float32,
    )
    clusters, combo_feats = extract_street_combo_features(
        b4, live, _TURN_I, _TURN_J, suit_cnt, b_rmask
    )
    return board_feats, clusters, combo_feats


@lru_cache(maxsize=8)
def street_pair_tables(
    live_cards: int, device: torch.device
) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    """Each live card's combos [L, L-1], then each combo's low and high live-card index [N]."""
    pi, pj = np.triu_indices(live_cards, k=1)
    cc = np.stack([np.flatnonzero((k == pi) | (k == pj)) for k in range(live_cards)], axis=0)
    cc_t, ti, tj = (torch.as_tensor(t, dtype=torch.long, device=device) for t in (cc, pi, pj))
    return cc_t, ti, tj


def turn_valid_opp_mass(reach_opp: torch.Tensor) -> torch.Tensor:
    """Exact card-removal non-colliding opponent reach mass for each of the 1,128 turn combos."""
    is_1d = reach_opp.ndim == 1
    opp = reach_opp[None] if is_1d else reach_opp
    dev = opp.device
    cc = torch.as_tensor(_TURN_CARD_COMBOS, dtype=torch.long, device=dev)
    ti = torch.as_tensor(_TURN_I, dtype=torch.long, device=dev)
    tj = torch.as_tensor(_TURN_J, dtype=torch.long, device=dev)
    card_sum = opp[:, cc].sum(dim=2)  # [B, 48]
    valid = opp.sum(dim=1, keepdim=True) - card_sum[:, ti] - card_sum[:, tj] + opp
    return valid[0] if is_1d else valid
