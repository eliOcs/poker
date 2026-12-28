"""Lossless neural infoset feature encoding for 6-max variable-stack NLHE."""

from __future__ import annotations

import math

import numpy as np

from deepcfr.games.abstraction import NUM_ACTIONS, LegalActionSet, LegalRaise
from deepcfr.games.cards import (
    CAT_HIGH_CARD,
    CAT_ONE_PAIR,
    CardId,
    canonicalize_cards_batch,
    compute_hand_strength_pct,
    evaluate_hand_5to7,
)
from deepcfr.games.nlhe6max import Street
from deepcfr.games.nlhe6max_state import (
    FULL_RING_SEATS,
    NUM_SEATS,
    VISIBLE_BOARD_CARDS,
    ActiveSeat,
    AllInSeat,
    CallRecord,
    FoldedSeat,
    NLHEState,
    NoAggressor,
    RaiseRecord,
    WithPreflopAggressor,
)
from deepcfr.games.preflop_equity import PREFLOP_EQUITY_6MAX, PREFLOP_EQUITY_HU, preflop_hand_index

HIST_SLOTS = 16
HIST_FEAT_DIM = 7
CARD_OFFSET = 0
HAND_BOARD_OFFSET = 7
STREET_OFFSET = 32
POSITION_OFFSET = 36
SCALAR_OFFSET = 42
SEAT_OFFSET = 54
LEGAL_ACTION_OFFSET = 78
HISTORY_OFFSET = 94
POSTFLOP_EXTRA_OFFSET = HISTORY_OFFSET + (HIST_SLOTS * HIST_FEAT_DIM)
POSTFLOP_EXTRA_DIM = 9
V6_EXTRA_OFFSET = POSTFLOP_EXTRA_OFFSET + POSTFLOP_EXTRA_DIM
V6_EXTRA_DIM = 6
NLHE_FEATURE_DIM = V6_EXTRA_OFFSET + V6_EXTRA_DIM

HandBoardFeatures = tuple[list[float], list[float]]
HandBoardCache = dict[tuple[tuple[CardId, CardId], tuple[CardId, ...]], HandBoardFeatures]

_LOG_SCALE = 5.0


def _log_bb(bb_val: float) -> float:
    return math.log1p(bb_val) / _LOG_SCALE


def _has_five_card_straight(rank_mask: int) -> bool:
    wheel_mask = (1 << 12) | 0b1111
    if (rank_mask & wheel_mask) == wheel_mask:
        return True
    return any(((rank_mask >> start) & 0b11111) == 0b11111 for start in range(9))


def _has_flush_draw(all_cards: list[CardId], hole_suits: set[int]) -> bool:
    suit_cnt = [0, 0, 0, 0]
    for c in all_cards:
        suit_cnt[c % 4] += 1
    return any(suit_cnt[su] == 4 and su in hole_suits for su in range(4))


def _normalized_straight_draw_outs(all_cards: list[CardId]) -> float:
    present_mask = 0
    for c in all_cards:
        present_mask |= 1 << (c // 4)
    completing_ranks = sum(
        1
        for cand in range(13)
        if not ((present_mask >> cand) & 1) and _has_five_card_straight(present_mask | (1 << cand))
    )
    return min(completing_ranks, 4) / 4.0


_MADE_HAND_CAT_OFFSET = 7
_STRAIGHT_WINDOWS: tuple[int, ...] = tuple(
    [sum(1 << (hi - k) for k in range(5)) for hi in range(12, 3, -1)] + [(1 << 12) | 0b1111]
)


def _max_straight_window_ranks(rank_mask: int) -> int:
    return max((rank_mask & w).bit_count() for w in _STRAIGHT_WINDOWS)


def _highest_unseen_rank_of_suit(vis_board: tuple[CardId, ...], suit: int) -> int:
    board_set = set(vis_board)
    return next(r for r in range(12, -1, -1) if (r * 4 + suit) not in board_set)


def _has_nut_flush_draw(hole: tuple[CardId, CardId], vis_board: tuple[CardId, ...]) -> bool:
    c0, c1 = hole
    s0, s1 = c0 % 4, c1 % 4
    all_sc = [0, 0, 0, 0]
    for c in (c0, c1, *vis_board):
        all_sc[c % 4] += 1
    for su in range(4):
        if all_sc[su] == 4 and (s0 == su or s1 == su):
            nut_card = _highest_unseen_rank_of_suit(vis_board, su) * 4 + su
            if c0 == nut_card or c1 == nut_card:
                return True
    return False


def _postflop_extra_features(
    hole: tuple[CardId, CardId],
    vis_board: tuple[CardId, ...],
    score: int,
    has_nut_fd: bool,
) -> list[float]:
    extra = [0.0] * POSTFLOP_EXTRA_DIM
    c0, c1 = hole
    s0, s1 = c0 % 4, c1 % 4

    extra[0] = compute_hand_strength_pct(hole, vis_board, hero_score=score)
    extra[1] = ((score >> 16) & 0xF) / 12.0
    extra[2] = ((score >> 12) & 0xF) / 12.0

    b_sc = [0, 0, 0, 0]
    b_rank_mask = 0
    for bc in vis_board:
        b_sc[bc % 4] += 1
        b_rank_mask |= 1 << (bc // 4)

    max_suit = max(b_sc)
    max_win = _max_straight_window_ranks(b_rank_mask)
    extra[3] = 1.0 if max_suit >= 4 else 0.0
    extra[4] = 1.0 if max_win >= 3 else 0.0
    extra[5] = 1.0 if max_win >= 4 else 0.0

    if max_suit >= 3:
        flush_suit = max(range(4), key=lambda su: b_sc[su])
        nut_card = _highest_unseen_rank_of_suit(vis_board, flush_suit) * 4 + flush_suit
        if c0 == nut_card or c1 == nut_card:
            extra[6] = 1.0
        elif s0 == flush_suit or s1 == flush_suit:
            extra[6] = 0.5

    extra[7] = 1.0 if has_nut_fd else 0.0

    if len(vis_board) == 5:
        board_score = evaluate_hand_5to7(vis_board)
        extra[8] = 1.0 if score == board_score else 0.0

    return extra


def _hand_board_features(
    hole: tuple[CardId, CardId], board: tuple[CardId, ...], street: Street
) -> HandBoardFeatures:
    feats = [0.0] * 25
    c0, c1 = hole
    r0, s0 = c0 // 4, c0 % 4
    r1, s1 = c1 // 4, c1 % 4
    hi, lo = (r0, r1) if r0 >= r1 else (r1, r0)

    feats[0] = hi / 12.0
    feats[1] = lo / 12.0
    feats[2] = 1.0 if hi == lo else 0.0
    feats[3] = 1.0 if s0 == s1 else 0.0
    gap = hi - lo
    feats[4] = gap / 12.0
    feats[5] = 1.0 if gap == 1 else 0.0
    both_broadway = hi >= 8 and lo >= 8
    feats[6] = 1.0 if both_broadway else 0.0

    vis_count = VISIBLE_BOARD_CARDS[street]
    vis_board = board[:vis_count]

    if vis_count == 0:
        cat = CAT_ONE_PAIR if hi == lo else CAT_HIGH_CARD
        feats[_MADE_HAND_CAT_OFFSET + cat] = 1.0
        return feats, [0.0] * POSTFLOP_EXTRA_DIM

    all_cards = [c0, c1, *vis_board]
    score = evaluate_hand_5to7(all_cards)
    cat = score >> 20
    feats[_MADE_HAND_CAT_OFFSET + cat] = 1.0

    b_ranks = [c // 4 for c in vis_board]
    b_suits = [c % 4 for c in vis_board]
    max_b_rank = max(b_ranks)

    has_nut_fd = False
    if street in (1, 2):
        feats[16] = 1.0 if _has_flush_draw(all_cards, {s0, s1}) else 0.0
        feats[17] = _normalized_straight_draw_outs(all_cards)
        has_nut_fd = _has_nut_flush_draw(hole, vis_board)

    has_top_pair = hi == max_b_rank or lo == max_b_rank
    is_overpair = hi == lo and hi > max_b_rank
    feats[18] = 1.0 if (has_top_pair or is_overpair) else 0.0
    feats[19] = 1.0 if is_overpair else 0.0

    b_rc: dict[int, int] = {}
    for r in b_ranks:
        b_rc[r] = b_rc.get(r, 0) + 1
    max_mult = max(b_rc.values())
    b_sc: dict[int, int] = {}
    for su in b_suits:
        b_sc[su] = b_sc.get(su, 0) + 1
    max_suit = max(b_sc.values())

    board_paired = max_mult >= 2
    board_trips_plus = max_mult >= 3
    board_flush_possible = max_suit >= 3
    board_two_tone = max_suit == 2
    feats[20] = 1.0 if board_paired else 0.0
    feats[21] = 1.0 if board_trips_plus else 0.0
    feats[22] = 1.0 if board_flush_possible else 0.0
    feats[23] = 1.0 if board_two_tone else 0.0
    feats[24] = max_b_rank / 12.0
    extra = _postflop_extra_features(hole, vis_board, score, has_nut_fd)
    return feats, extra


def seat_features(state: NLHEState, hero: int, bb: float) -> np.ndarray:
    """Describe every seat of the table, clockwise from the hero, as `[FULL_RING_SEATS, 4]`."""
    feats = np.zeros((FULL_RING_SEATS, 4), dtype=np.float32)
    for k in range(state.num_seats):
        s = (hero + k) % state.num_seats
        seat_state = state.seats[s]
        feats[k, 0] = _log_bb(state.seat_stack(s) / bb)
        feats[k, 1] = _log_bb(state.street_bets[s] / bb)
        feats[k, 2] = 0.0 if isinstance(seat_state, FoldedSeat) else 1.0
        feats[k, 3] = 1.0 if isinstance(seat_state, AllInSeat) else 0.0
    return feats


def _legal_action_features(legal: LegalActionSet, bb: float) -> np.ndarray:
    feats = np.zeros((NUM_ACTIONS, 2), dtype=np.float32)
    for act in legal.actions:
        feats[act.action_id, 0] = 1.0
        if isinstance(act, LegalRaise):
            feats[act.action_id, 1] = _log_bb(act.raise_to / bb)
    return feats.ravel()


def _history_features(state: NLHEState, hero: int) -> np.ndarray:
    n = state.num_seats
    feats = np.zeros((HIST_SLOTS, HIST_FEAT_DIM), dtype=np.float32)
    for idx, rec in enumerate(state.history[-HIST_SLOTS:]):
        feats[idx, 0] = ((rec.seat - hero) % n) / max(n - 1, 1)
        feats[idx, 1] = rec.street / 3.0
        if isinstance(rec.action, CallRecord):
            feats[idx, 2] = 1.0
        elif isinstance(rec.action, RaiseRecord):
            feats[idx, 4 if rec.action.is_all_in else 3] = 1.0
        else:
            continue
        feats[idx, 5] = _log_bb(rec.action.amount_bb)
        feats[idx, 6] = min(rec.action.pot_ratio, 3.0) / 3.0
    return feats.ravel()


def _cached_hand_board_features(state: NLHEState, cache: HandBoardCache) -> HandBoardFeatures:
    hole = state.hole[state.acting_seat]
    key = (hole, state.board[: VISIBLE_BOARD_CARDS[state.street]])
    if key not in cache:
        cache[key] = _hand_board_features(hole, state.board, state.street)
    return cache[key]


def _canonical_cards(states: list[NLHEState]) -> np.ndarray:
    return canonicalize_cards_batch(
        np.array([st.hole[st.acting_seat] for st in states], dtype=np.int32).reshape(-1, 2),
        np.array([st.board for st in states], dtype=np.int32).reshape(-1, 5),
        np.array([st.street for st in states], dtype=np.int32),
    )


def encode_state(
    state: NLHEState,
    legal: LegalActionSet | None = None,
) -> np.ndarray:
    return encode_states_batch([state], [state.legal_actions() if legal is None else legal])[0]


def _encode_state_with_cards(
    state: NLHEState,
    legal_set: LegalActionSet,
    canonical_cards: np.ndarray,
    hand_board: HandBoardFeatures,
) -> np.ndarray:
    hero = state.acting_seat
    n = state.num_seats
    if n > FULL_RING_SEATS:
        raise ValueError(f"Unsupported table size {n}; maximum is {FULL_RING_SEATS}")
    bb = float(state.big_blind)
    out = np.zeros(NLHE_FEATURE_DIM, dtype=np.float32)

    out[CARD_OFFSET:HAND_BOARD_OFFSET] = canonical_cards

    hb_feats, extra_feats = hand_board
    out[HAND_BOARD_OFFSET:STREET_OFFSET] = hb_feats
    out[POSTFLOP_EXTRA_OFFSET:V6_EXTRA_OFFSET] = extra_feats

    out[STREET_OFFSET + state.street] = 1.0

    rel_pos = (hero - state.button) % n
    if rel_pos < NUM_SEATS:
        out[POSITION_OFFSET + rel_pos] = 1.0

    pot_bb = state.pot / bb
    to_call = max(0, state.current_bet - state.street_bets[hero])
    to_call_bb = to_call / bb
    hero_stack_bb = state.seat_stack(hero) / bb

    live_opp_stacks = [
        state.seat_stack(i)
        for i in range(n)
        if i != hero and not isinstance(state.seats[i], FoldedSeat)
    ]
    max_opp_stack_bb = max(live_opp_stacks) / bb
    eff_stack_bb = min(hero_stack_bb, max_opp_stack_bb)
    spr = eff_stack_bb / max(pot_bb, 1.0)

    out[SCALAR_OFFSET + 0] = _log_bb(pot_bb)
    out[SCALAR_OFFSET + 1] = _log_bb(to_call_bb)
    out[SCALAR_OFFSET + 2] = to_call / max(state.pot + to_call, 1)
    out[SCALAR_OFFSET + 3] = _log_bb(hero_stack_bb)
    out[SCALAR_OFFSET + 4] = _log_bb(eff_stack_bb)
    out[SCALAR_OFFSET + 5] = math.log1p(spr) / 4.0
    out[SCALAR_OFFSET + 6] = state.total_bets[hero] / max(state.initial_stacks[hero], 1)
    out[SCALAR_OFFSET + 7] = state.raises_this_street / 4.0

    live_seats = [i for i in range(n) if not isinstance(state.seats[i], FoldedSeat)]
    can_act_cnt = sum(1 for i in live_seats if isinstance(state.seats[i], ActiveSeat))
    out[SCALAR_OFFSET + 8] = len(live_seats) / float(NUM_SEATS)
    out[SCALAR_OFFSET + 9] = can_act_cnt / float(NUM_SEATS)
    out[SCALAR_OFFSET + 10] = 1.0 if to_call > 0 else 0.0

    def postflop_order(seat: int) -> int:
        return (seat - state.button - 1) % n

    hero_ord = postflop_order(hero)
    live_opps = [i for i in live_seats if i != hero]
    behind = sum(1 for i in live_opps if postflop_order(i) < hero_ord)
    out[SCALAR_OFFSET + 11] = behind / float(len(live_opps))

    pf_idx = preflop_hand_index(state.hole[hero])
    out[V6_EXTRA_OFFSET + 0] = (
        float(out[POSTFLOP_EXTRA_OFFSET + 0]) ** len(live_opps) if state.street > 0 else 0.0
    )
    out[V6_EXTRA_OFFSET + 1] = PREFLOP_EQUITY_HU[pf_idx]
    out[V6_EXTRA_OFFSET + 2] = PREFLOP_EQUITY_6MAX[pf_idx]
    out[V6_EXTRA_OFFSET + 3] = (
        1.0
        if isinstance(state.aggressors, WithPreflopAggressor) and state.aggressors.preflop == hero
        else 0.0
    )
    out[V6_EXTRA_OFFSET + 4] = (
        1.0
        if not isinstance(state.aggressors, NoAggressor) and state.aggressors.last == hero
        else 0.0
    )
    dealt_players = sum(1 for st in state.initial_stacks if st > 0)
    out[V6_EXTRA_OFFSET + 5] = (NUM_SEATS - dealt_players) / float(NUM_SEATS - 2)

    out[SEAT_OFFSET:LEGAL_ACTION_OFFSET] = seat_features(state, hero, bb)[:NUM_SEATS].ravel()
    out[LEGAL_ACTION_OFFSET:HISTORY_OFFSET] = _legal_action_features(legal_set, bb)
    out[HISTORY_OFFSET:POSTFLOP_EXTRA_OFFSET] = _history_features(state, hero)
    return out


def encode_states_batch(
    states: list[NLHEState],
    legals: list[LegalActionSet],
    *,
    hb_cache: HandBoardCache | None = None,
) -> np.ndarray:
    if len(states) != len(legals):
        raise ValueError(
            f"Mismatched batch lengths: {len(states)} states vs {len(legals)} legal sets"
        )
    n = len(states)
    out = np.empty((n, NLHE_FEATURE_DIM), dtype=np.float32)
    cache: HandBoardCache = {} if hb_cache is None else hb_cache
    cards = _canonical_cards(states)
    for i, (state, legal) in enumerate(zip(states, legals, strict=True)):
        hand_board = _cached_hand_board_features(state, cache)
        out[i] = _encode_state_with_cards(state, legal, cards[i], hand_board)
    return out
