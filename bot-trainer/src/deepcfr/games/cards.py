"""Fast vectorized 5/7-card Texas Hold'em evaluator, card parsing & suit canonicalization.

Card encoding: integer 0..51 where:
  rank = card // 4  (0='2', 1='3', ..., 8='T', 9='J', 10='Q', 11='K', 12='A')
  suit = card % 4   (0='c', 1='d', 2='h', 3='s')
  52 = absent / undealt card.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import NewType

import numpy as np

CardId = NewType("CardId", int)

RANKS = "23456789TJQKA"
SUITS = "cdhs"
RANK_TO_INT = {ch: i for i, ch in enumerate(RANKS)}
SUIT_TO_INT = {ch: i for i, ch in enumerate(SUITS)}
ABSENT_CARD = 52

CAT_HIGH_CARD = 0
CAT_ONE_PAIR = 1
CAT_TWO_PAIR = 2
CAT_THREE_OF_A_KIND = 3
CAT_STRAIGHT = 4
CAT_FLUSH = 5
CAT_FULL_HOUSE = 6
CAT_FOUR_OF_A_KIND = 7
CAT_STRAIGHT_FLUSH = 8


def make_card_id(idx: int) -> CardId:
    if isinstance(idx, bool) or not isinstance(idx, int) or not (0 <= idx < 52):
        raise ValueError(f"Card index out of range 0..51: {idx!r}")
    return CardId(idx)


def parse_card(text: str) -> CardId:
    """Parse Pluton/standard card string like 'Ah', 'Td', '2c' into 0..51."""
    s = text.strip()
    if len(s) != 2:
        raise ValueError(f"Invalid card string: {text!r}")
    r = RANK_TO_INT[s[0].upper()]
    su = SUIT_TO_INT[s[1].lower()]
    return CardId(r * 4 + su)


def format_card(card: CardId) -> str:
    return f"{RANKS[card // 4]}{SUITS[card % 4]}"


def _build_bitmask_tables() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    table_size = 1 << len(RANKS)
    straight_high = np.zeros(table_size, dtype=np.int32)
    flush_score = np.zeros(table_size, dtype=np.int32)
    top5_packed = np.zeros(table_size, dtype=np.int32)

    straight_masks: list[tuple[int, int]] = []
    for hi in range(12, 3, -1):
        m = sum(1 << (hi - k) for k in range(5))
        straight_masks.append((m, hi))
    wheel_mask = (1 << 12) | 0b1111
    straight_masks.append((wheel_mask, 3))

    for mask in range(table_size):
        straight_high_rank = 0
        for sm, hi in straight_masks:
            if (mask & sm) == sm:
                straight_high_rank = hi
                break
        straight_high[mask] = straight_high_rank

        ranks = [r for r in range(12, -1, -1) if (mask >> r) & 1]
        if len(ranks) >= 5:
            p5 = (
                (ranks[0] << 16)
                | (ranks[1] << 12)
                | (ranks[2] << 8)
                | (ranks[3] << 4)
                | ranks[4]
            )
            top5_packed[mask] = p5
            if straight_high_rank > 0:
                flush_score[mask] = (CAT_STRAIGHT_FLUSH << 20) | (straight_high_rank << 16)
            else:
                flush_score[mask] = (CAT_FLUSH << 20) | p5

    return straight_high, flush_score, top5_packed


_STRAIGHT_HIGH, _FLUSH_SCORE, _TOP5_PACKED = _build_bitmask_tables()
_POW2_RANKS = (1 << np.arange(13, dtype=np.int32))
_RANK_WEIGHTS = np.arange(13, dtype=np.int32)


def evaluate_7cards_batch(cards: np.ndarray) -> np.ndarray:
    """Vectorized exact 7-card Texas Hold'em hand evaluator.

    Args:
        cards: int array of shape [..., 7] with card indices in 0..51.

    Returns:
        int32 array of shape [...] where strictly larger score = stronger hand.
    """
    if cards.shape[-1] != 7:
        raise ValueError(f"Expected last dimension 7, got {cards.shape}")
    return evaluate_5to7_batch(cards)


def evaluate_5to7_batch(cards: np.ndarray) -> np.ndarray:
    """Vectorized exact 5-, 6-, or 7-card Texas Hold'em hand evaluator.

    Args:
        cards: int array of shape [..., K] with K in {5, 6, 7} and card indices in 0..51.

    Returns:
        int32 array of shape [...] where strictly larger score = stronger hand.
    """
    k = cards.shape[-1]
    if not (5 <= k <= 7):
        raise ValueError(f"Need 5..7 cards, got {k}")
    orig_shape = cards.shape[:-1]
    c = np.asarray(cards, dtype=np.int32).reshape(-1, k)
    n = c.shape[0]
    if n == 0:
        return np.empty(orig_shape, dtype=np.int32)

    ranks = c >> 2
    suits = c & 3
    rank_bits = 1 << ranks

    suit_masks = np.zeros((n, 4), dtype=np.int32)
    for s in range(4):
        suit_masks[:, s] = np.bitwise_or.reduce(
            np.where(suits == s, rank_bits, 0), axis=1
        )

    flush_scores = _FLUSH_SCORE[suit_masks].max(axis=1)
    all_mask = (
        suit_masks[:, 0] | suit_masks[:, 1] | suit_masks[:, 2] | suit_masks[:, 3]
    )
    rc = (
        ((suit_masks[:, 0:1] & _POW2_RANKS) != 0).astype(np.int32)
        + ((suit_masks[:, 1:2] & _POW2_RANKS) != 0).astype(np.int32)
        + ((suit_masks[:, 2:3] & _POW2_RANKS) != 0).astype(np.int32)
        + ((suit_masks[:, 3:4] & _POW2_RANKS) != 0).astype(np.int32)
    )

    quad_r = np.full(n, -1, dtype=np.int32)
    trip1 = np.full(n, -1, dtype=np.int32)
    trip2 = np.full(n, -1, dtype=np.int32)
    pair1 = np.full(n, -1, dtype=np.int32)
    pair2 = np.full(n, -1, dtype=np.int32)
    sing1 = np.full(n, -1, dtype=np.int32)
    sing2 = np.full(n, -1, dtype=np.int32)
    sing3 = np.full(n, -1, dtype=np.int32)

    for r in range(12, -1, -1):
        cnt = rc[:, r]
        m4 = cnt == 4
        quad_r = np.where(m4 & (quad_r < 0), r, quad_r)

        m3 = cnt == 3
        take_t2 = m3 & (trip1 >= 0) & (trip2 < 0)
        take_t1 = m3 & (trip1 < 0)
        trip2 = np.where(take_t2, r, trip2)
        trip1 = np.where(take_t1, r, trip1)

        m2 = cnt == 2
        take_p2 = m2 & (pair1 >= 0) & (pair2 < 0)
        take_p1 = m2 & (pair1 < 0)
        pair2 = np.where(take_p2, r, pair2)
        pair1 = np.where(take_p1, r, pair1)

        m1 = cnt == 1
        take_s3 = m1 & (sing2 >= 0) & (sing3 < 0)
        take_s2 = m1 & (sing1 >= 0) & (sing2 < 0)
        take_s1 = m1 & (sing1 < 0)
        sing3 = np.where(take_s3, r, sing3)
        sing2 = np.where(take_s2, r, sing2)
        sing1 = np.where(take_s1, r, sing1)

    score = (CAT_HIGH_CARD << 20) | _TOP5_PACKED[all_mask]

    has_1p = pair1 >= 0
    s_1p = (
        (CAT_ONE_PAIR << 20)
        | (pair1 << 16)
        | (np.maximum(sing1, 0) << 12)
        | (np.maximum(sing2, 0) << 8)
        | (np.maximum(sing3, 0) << 4)
    )
    score = np.where(has_1p, s_1p, score)

    has_2p = pair2 >= 0
    p1_bit = np.where(has_2p, 1 << np.maximum(pair1, 0), 0)
    p2_bit = np.where(has_2p, 1 << np.maximum(pair2, 0), 0)
    rem_2p_mask = all_mask & ~(p1_bit | p2_bit)
    kicker_2p = np.zeros(n, dtype=np.int32)
    for r in range(12, -1, -1):
        kicker_2p = np.where((kicker_2p == 0) & (((rem_2p_mask >> r) & 1) != 0), r, kicker_2p)
    s_2p = (CAT_TWO_PAIR << 20) | (pair1 << 16) | (pair2 << 12) | (kicker_2p << 8)
    score = np.where(has_2p, s_2p, score)

    has_3k = trip1 >= 0
    s_3k = (
        (CAT_THREE_OF_A_KIND << 20)
        | (trip1 << 16)
        | (np.maximum(sing1, 0) << 12)
        | (np.maximum(sing2, 0) << 8)
    )
    score = np.where(has_3k, s_3k, score)

    st_hi = _STRAIGHT_HIGH[all_mask]
    s_st = (CAT_STRAIGHT << 20) | (st_hi << 16)
    score = np.where(st_hi > 0, np.maximum(score, s_st), score)

    score = np.maximum(score, flush_scores)

    fh_pair = np.maximum(trip2, pair1)
    has_fh = has_3k & (fh_pair >= 0)
    s_fh = (CAT_FULL_HOUSE << 20) | (trip1 << 16) | (fh_pair << 12)
    score = np.where(has_fh, np.maximum(score, s_fh), score)

    has_4k = quad_r >= 0
    rem_4k_mask = all_mask & ~np.where(has_4k, 1 << np.maximum(quad_r, 0), 0)
    kicker_4k = np.zeros(n, dtype=np.int32)
    for r in range(12, -1, -1):
        kicker_4k = np.where((kicker_4k == 0) & (((rem_4k_mask >> r) & 1) != 0), r, kicker_4k)
    s_4k = (CAT_FOUR_OF_A_KIND << 20) | (quad_r << 16) | (kicker_4k << 12)
    score = np.where(has_4k, np.maximum(score, s_4k), score)

    score = np.maximum(score, flush_scores)

    return score.reshape(orig_shape)


_PAIR_TRI_CACHE: dict[int, tuple[np.ndarray, np.ndarray]] = {}


def _pair_indices(n: int) -> tuple[np.ndarray, np.ndarray]:
    cached = _PAIR_TRI_CACHE.get(n)
    if cached is None:
        cached = np.triu_indices(n, k=1)
        _PAIR_TRI_CACHE[n] = cached
    return cached


def compute_hand_strength_pct(
    hole: tuple[CardId, CardId],
    vis_board: Sequence[CardId],
    *,
    hero_score: int | None = None,
) -> float:
    """Exact showdown percentile vs all unseen 2-card opponent hands on `vis_board`."""
    vis = len(vis_board)
    if vis not in (3, 4, 5):
        raise ValueError(f"Expected 3, 4, or 5 visible board cards, got {vis}")
    used = {int(hole[0]), int(hole[1]), *(int(c) for c in vis_board)}
    rem = np.array([c for c in range(52) if c not in used], dtype=np.int32)
    i_idx, j_idx = _pair_indices(len(rem))
    num_opp = len(i_idx)
    hands = np.empty((num_opp, 2 + vis), dtype=np.int32)
    hands[:, 0] = rem[i_idx]
    hands[:, 1] = rem[j_idx]
    for b_idx, bc in enumerate(vis_board):
        hands[:, 2 + b_idx] = int(bc)
    opp_scores = evaluate_5to7_batch(hands)
    hs = evaluate_hand_5to7([hole[0], hole[1], *vis_board]) if hero_score is None else hero_score
    wins = int((hs > opp_scores).sum())
    ties = int((hs == opp_scores).sum())
    return (wins + 0.5 * ties) / float(num_opp)


def evaluate_hand_5to7(cards: Sequence[CardId] | np.ndarray) -> int:
    arr = np.asarray(cards, dtype=np.int32)
    k = len(arr)
    if k == 7:
        return int(evaluate_7cards_batch(arr.reshape(1, 7))[0])
    if not (5 <= k <= 7):
        raise ValueError(f"Need 5..7 cards, got {k}")
    ranks = arr >> 2
    suits = arr & 3
    suit_masks = [0, 0, 0, 0]
    for r, s in zip(ranks.tolist(), suits.tolist()):
        suit_masks[s] |= 1 << r
    fl = max(int(_FLUSH_SCORE[m]) for m in suit_masks)
    all_mask = suit_masks[0] | suit_masks[1] | suit_masks[2] | suit_masks[3]
    rc = [0] * 13
    for r in ranks.tolist():
        rc[r] += 1
    quads = [r for r in range(12, -1, -1) if rc[r] == 4]
    trips = [r for r in range(12, -1, -1) if rc[r] == 3]
    pairs = [r for r in range(12, -1, -1) if rc[r] == 2]
    sings = [r for r in range(12, -1, -1) if rc[r] == 1]

    score = (CAT_HIGH_CARD << 20) | int(_TOP5_PACKED[all_mask])
    if pairs:
        k1 = sings[0] if len(sings) > 0 else 0
        k2 = sings[1] if len(sings) > 1 else 0
        k3 = sings[2] if len(sings) > 2 else 0
        score = max(score, (CAT_ONE_PAIR << 20) | (pairs[0] << 16) | (k1 << 12) | (k2 << 8) | (k3 << 4))
    if len(pairs) >= 2:
        rem = [r for r in range(12, -1, -1) if rc[r] > 0 and r != pairs[0] and r != pairs[1]]
        k1 = rem[0] if rem else 0
        score = max(score, (CAT_TWO_PAIR << 20) | (pairs[0] << 16) | (pairs[1] << 12) | (k1 << 8))
    if trips:
        k1 = sings[0] if len(sings) > 0 else 0
        k2 = sings[1] if len(sings) > 1 else 0
        score = max(score, (CAT_THREE_OF_A_KIND << 20) | (trips[0] << 16) | (k1 << 12) | (k2 << 8))
    st = int(_STRAIGHT_HIGH[all_mask])
    if st > 0:
        score = max(score, (CAT_STRAIGHT << 20) | (st << 16))
    score = max(score, fl)
    if trips and (len(trips) >= 2 or pairs):
        p = max(trips[1] if len(trips) >= 2 else -1, pairs[0] if pairs else -1)
        score = max(score, (CAT_FULL_HOUSE << 20) | (trips[0] << 16) | (p << 12))
    if quads:
        rem = [r for r in range(12, -1, -1) if rc[r] > 0 and r != quads[0]]
        k1 = rem[0] if rem else 0
        score = max(score, (CAT_FOUR_OF_A_KIND << 20) | (quads[0] << 16) | (k1 << 12))
    return score


def canonicalize_cards_batch(hole: np.ndarray, board: np.ndarray, street: np.ndarray) -> np.ndarray:
    """Lossless suit-isomorphic canonicalization of [hole0, hole1, flop0..2, turn, river].

    Sorts hole cards descending by rank, sorts flop cards descending by rank, masks
    undealt board cards to ABSENT_CARD (52), and relabels suits 0..3 in order of first
    appearance. This reduces card-space symmetry by up to 24x with zero information loss.

    Args:
        hole: int32 [N, 2]
        board: int32 [N, 5]
        street: int32 [N] (0=preflop, 1=flop, 2=turn, 3=river)

    Returns:
        int32 [N, 7] canonical card indices (0..51 or 52 for undealt).
    """
    n = hole.shape[0]
    out = np.full((n, 7), ABSENT_CARD, dtype=np.int32)

    high_card = np.maximum(hole[:, 0], hole[:, 1])
    low_card = np.minimum(hole[:, 0], hole[:, 1])
    out[:, 0] = high_card
    out[:, 1] = low_card

    has_flop = street >= 1
    if np.any(has_flop):
        flop_sorted = np.sort(board[:, 0:3], axis=1)[:, ::-1]
        out[:, 2:5] = np.where(has_flop[:, None], flop_sorted, ABSENT_CARD)

    has_turn = street >= 2
    out[:, 5] = np.where(has_turn, board[:, 3], ABSENT_CARD)

    has_river = street >= 3
    out[:, 6] = np.where(has_river, board[:, 4], ABSENT_CARD)

    if np.any((out[:, :2] < 0) | (out[:, :2] >= ABSENT_CARD)):
        raise ValueError("Hole card IDs must be in range 0..51")
    if np.any((out[:, 2:] < 0) | (out[:, 2:] > ABSENT_CARD)):
        raise ValueError(f"Board card IDs must be in range 0..{ABSENT_CARD}")

    suit_map = np.full((n, 4), -1, dtype=np.int32)
    next_suit = np.zeros(n, dtype=np.int32)
    idx_n = np.arange(n, dtype=np.int32)

    for col in range(7):
        cid = out[:, col]
        present = cid != ABSENT_CARD
        if not np.any(present):
            continue
        r = cid >> 2
        s = cid & 3
        cur = suit_map[idx_n, np.where(present, s, 0)]
        unassigned = present & (cur < 0)
        if np.any(unassigned):
            suit_map[idx_n[unassigned], s[unassigned]] = next_suit[unassigned]
            next_suit[unassigned] += 1
        mapped_s = suit_map[idx_n, np.where(present, s, 0)]
        out[:, col] = np.where(present, (r << 2) | mapped_s, ABSENT_CARD)

    return out


def hand_class_169(c0: CardId, c1: CardId) -> str:
    """Convert two card indices into canonical 169-class notation ('AA', 'AKs', 'AKo')."""
    r0, s0 = c0 // 4, c0 % 4
    r1, s1 = c1 // 4, c1 % 4
    hi, lo = (r0, r1) if r0 >= r1 else (r1, r0)
    if hi == lo:
        return f"{RANKS[hi]}{RANKS[lo]}"
    return f"{RANKS[hi]}{RANKS[lo]}{'s' if s0 == s1 else 'o'}"
