from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Literal

import numpy as np

from deepcfr.games.abstraction import (
    ABSTRACT_ACTION_IDS,
    ACT_ALL_IN,
    ACT_CHECK_CALL,
    ACT_FOLD,
    ACT_RAISE_LARGE,
    ACT_RAISE_MED,
    ACT_RAISE_POT,
    ACT_RAISE_SMALL,
    AbstractActionId,
    Street,
)
from deepcfr.games.cards import (
    CAT_ONE_PAIR,
    CAT_STRAIGHT,
    CAT_THREE_OF_A_KIND,
    CAT_TWO_PAIR,
    CardId,
    evaluate_hand_5to7,
)
from deepcfr.games.nlhe6max_state import NUM_SEATS, VISIBLE_BOARD_CARDS, NLHEState

ArchetypeStyle = Literal["random", "station", "nit", "maniac", "tag_rec"]
OpponentPoolName = Literal["random", "station", "nit", "maniac", "tag_rec", "mixed"]
_ARCHETYPE_BY_NAME: dict[str, ArchetypeStyle] = {
    "random": "random",
    "station": "station",
    "nit": "nit",
    "maniac": "maniac",
    "tag_rec": "tag_rec",
}
_OPPONENT_POOL_BY_NAME: dict[str, OpponentPoolName] = {
    **_ARCHETYPE_BY_NAME,
    "mixed": "mixed",
}
MIXED_OPPONENT_LINEUP: tuple[ArchetypeStyle, ...] = (
    "station",
    "nit",
    "maniac",
    "tag_rec",
    "tag_rec",
)


def opponent_slot_for_seat(acting_seat: int, hero_seat: int, num_seats: int = NUM_SEATS) -> int:
    return (acting_seat - hero_seat - 1) % num_seats


def parse_opponent_pool_name(name: str) -> OpponentPoolName:
    pool = _OPPONENT_POOL_BY_NAME.get(name)
    if pool is None:
        raise ValueError(f"Unknown opponent archetype: {name!r}")
    return pool


def opponent_styles_for(name: OpponentPoolName) -> tuple[ArchetypeStyle, ...]:
    if name == "mixed":
        return MIXED_OPPONENT_LINEUP
    return (name,) * (NUM_SEATS - 1)


def preflop_strength_score(hole: tuple[CardId, CardId]) -> float:
    """Simple Chen-like heuristic preflop score in [0, 1] for recreational bot baselines."""
    c0, c1 = hole
    r0, s0 = c0 // 4, c0 % 4
    r1, s1 = c1 // 4, c1 % 4
    hi, lo = (r0, r1) if r0 >= r1 else (r1, r0)
    suited = s0 == s1
    pair = hi == lo

    if pair:
        return 0.52 + 0.48 * (hi / 12.0)
    score = (hi * 1.4 + lo * 0.7) / (12 * 2.1) * 0.72
    if suited:
        score += 0.10
    gap = hi - lo
    if gap == 1:
        score += 0.06
    elif gap == 2:
        score += 0.03
    elif gap >= 4:
        score -= 0.08
    if hi == 12 and lo >= 8:
        score += 0.12
    return max(0.0, min(1.0, score))


def _one_pair_strength(c0: CardId, c1: CardId, board_ranks: list[int], sub_rank: int) -> float:
    h0, h1 = c0 // 4, c1 // 4
    max_b = max(board_ranks)
    if h0 == h1 and h0 > max_b:
        return 0.72
    if h0 == max_b or h1 == max_b:
        kicker = h1 if h0 == max_b else h0
        return 0.60 + 0.08 * (kicker / 12.0)
    if h0 == h1 or h0 in board_ranks or h1 in board_ranks:
        return 0.44 + 0.10 * (sub_rank / 12.0)
    return 0.28


def _unmade_hand_strength(
    street: Street, c0: CardId, c1: CardId, vis_board: Sequence[CardId]
) -> float:
    strength = 0.12 + 0.12 * (max(c0 // 4, c1 // 4) / 12.0)
    if street in (1, 2):
        sc = [0, 0, 0, 0]
        for c in (c0, c1, *vis_board):
            sc[c % 4] += 1
        has_flush_draw = any(sc[s] == 4 and s in (c0 % 4, c1 % 4) for s in range(4))
        if has_flush_draw:
            strength = max(strength, 0.48)
    return strength


def postflop_heuristic_strength(state: NLHEState, seat: int) -> float:
    """Fast heuristic postflop strength in [0, 1] (made hand + draws) for ABC recreational bot."""
    vis = VISIBLE_BOARD_CARDS[state.street]
    c0, c1 = state.hole[seat]
    vis_board = state.board[:vis]
    score = evaluate_hand_5to7([c0, c1, *vis_board])
    cat = score >> 20
    sub_rank = (score >> 16) & 0xF

    if cat >= CAT_STRAIGHT:
        return min(0.99, 0.88 + 0.025 * (cat - CAT_STRAIGHT))
    if cat == CAT_THREE_OF_A_KIND:
        return 0.84
    if cat == CAT_TWO_PAIR:
        return 0.76
    if cat == CAT_ONE_PAIR:
        return _one_pair_strength(c0, c1, [c // 4 for c in vis_board], sub_rank)
    return _unmade_hand_strength(state.street, c0, c1, vis_board)


def _pick_first_legal(
    mask: list[bool], preferred: tuple[AbstractActionId, ...]
) -> AbstractActionId:
    for a in preferred:
        if mask[a]:
            return a
    for a in ABSTRACT_ACTION_IDS:
        if mask[a]:
            return a
    raise ValueError("No legal actions available in mask")


def _call_or_open(mask: list[bool]) -> AbstractActionId:
    return _pick_first_legal(
        mask, (ACT_CHECK_CALL, ACT_RAISE_SMALL, ACT_RAISE_POT, ACT_ALL_IN, ACT_FOLD)
    )


class _DecisionCtx:
    __slots__ = ("mask", "pot_odds", "r", "rng", "seat", "st", "to_call")

    def __init__(
        self,
        st: NLHEState,
        mask: list[bool],
        seat: int,
        to_call: int,
        pot_odds: float,
        r: float,
        rng: np.random.Generator,
    ) -> None:
        self.st = st
        self.mask = mask
        self.seat = seat
        self.to_call = to_call
        self.pot_odds = pot_odds
        self.r = r
        self.rng = rng


_ActionFn = Callable[[_DecisionCtx], AbstractActionId]


@dataclass(frozen=True, slots=True)
class _ArchetypePolicy:
    preflop: _ActionFn
    postflop: _ActionFn


def _act_random(ctx: _DecisionCtx) -> AbstractActionId:
    legal: list[AbstractActionId] = [a for a in ABSTRACT_ACTION_IDS if ctx.mask[a]]
    return legal[int(ctx.rng.integers(0, len(legal)))]


def _act_station(ctx: _DecisionCtx) -> AbstractActionId:
    if ctx.to_call == 0:
        if ctx.r < 0.15:
            return _pick_first_legal(ctx.mask, (ACT_RAISE_SMALL, ACT_RAISE_MED, ACT_CHECK_CALL))
        return ACT_CHECK_CALL
    if ctx.r < 0.05 and ctx.mask[ACT_FOLD]:
        return ACT_FOLD
    return _call_or_open(ctx.mask)


def _act_nit_preflop(ctx: _DecisionCtx) -> AbstractActionId:
    strength = preflop_strength_score(ctx.st.hole[ctx.seat])
    if strength >= 0.78:
        return _pick_first_legal(ctx.mask, (ACT_RAISE_SMALL, ACT_RAISE_MED, ACT_CHECK_CALL))
    if strength >= 0.62 and ctx.to_call <= 3 * ctx.st.big_blind and ctx.mask[ACT_CHECK_CALL]:
        return ACT_CHECK_CALL
    return ACT_FOLD if ctx.mask[ACT_FOLD] else _call_or_open(ctx.mask)


def _act_nit_postflop(ctx: _DecisionCtx) -> AbstractActionId:
    strength = postflop_heuristic_strength(ctx.st, ctx.seat)
    if strength >= 0.72:
        return _pick_first_legal(
            ctx.mask, (ACT_RAISE_MED, ACT_RAISE_LARGE, ACT_ALL_IN, ACT_CHECK_CALL)
        )
    if strength >= 0.56 and ctx.pot_odds <= 0.30:
        return ACT_CHECK_CALL
    return ACT_FOLD if ctx.mask[ACT_FOLD] else ACT_CHECK_CALL


def _act_maniac_preflop(ctx: _DecisionCtx) -> AbstractActionId:
    strength = preflop_strength_score(ctx.st.hole[ctx.seat])
    if strength >= 0.35 or ctx.r < 0.45:
        if ctx.r < 0.65:
            return _pick_first_legal(
                ctx.mask, (ACT_RAISE_LARGE, ACT_RAISE_POT, ACT_RAISE_MED, ACT_ALL_IN)
            )
        return _call_or_open(ctx.mask)
    return ACT_FOLD if ctx.mask[ACT_FOLD] else _call_or_open(ctx.mask)


def _act_maniac_postflop(ctx: _DecisionCtx) -> AbstractActionId:
    strength = postflop_heuristic_strength(ctx.st, ctx.seat)
    if strength >= 0.45 or ctx.r < 0.50:
        if ctx.r < 0.65:
            return _pick_first_legal(
                ctx.mask, (ACT_RAISE_LARGE, ACT_RAISE_POT, ACT_ALL_IN, ACT_RAISE_SMALL)
            )
        return ACT_CHECK_CALL
    return ACT_FOLD if ctx.mask[ACT_FOLD] else ACT_CHECK_CALL


def _act_tag_rec_preflop(ctx: _DecisionCtx) -> AbstractActionId:
    st = ctx.st
    strength = preflop_strength_score(st.hole[ctx.seat])
    rel_pos = (ctx.seat - st.button) % st.num_seats
    pos_adj = 0.12 if rel_pos == 0 else (0.07 if rel_pos == 5 else (0.03 if rel_pos == 4 else 0.0))
    eff_s = strength + pos_adj
    if st.raises_this_street == 0:
        if eff_s >= 0.64:
            return _pick_first_legal(ctx.mask, (ACT_RAISE_SMALL, ACT_RAISE_MED, ACT_CHECK_CALL))
        if ctx.to_call == 0:
            return ACT_CHECK_CALL
        if eff_s >= 0.54 and ctx.to_call <= st.big_blind and ctx.mask[ACT_CHECK_CALL]:
            return ACT_CHECK_CALL
        return ACT_FOLD if ctx.mask[ACT_FOLD] else _call_or_open(ctx.mask)
    if st.raises_this_street == 1:
        if strength >= 0.80:
            return _pick_first_legal(
                ctx.mask, (ACT_RAISE_SMALL, ACT_RAISE_MED, ACT_ALL_IN, ACT_CHECK_CALL)
            )
        if eff_s >= 0.60 and ctx.pot_odds <= 0.35:
            return ACT_CHECK_CALL
        return ACT_FOLD if ctx.mask[ACT_FOLD] else ACT_CHECK_CALL
    if strength >= 0.88:
        return _pick_first_legal(ctx.mask, (ACT_ALL_IN, ACT_RAISE_SMALL, ACT_CHECK_CALL))
    if strength >= 0.78 and ctx.pot_odds <= 0.35:
        return ACT_CHECK_CALL
    return ACT_FOLD if ctx.mask[ACT_FOLD] else ACT_CHECK_CALL


def _act_tag_rec_postflop(ctx: _DecisionCtx) -> AbstractActionId:
    strength = postflop_heuristic_strength(ctx.st, ctx.seat)
    if ctx.to_call == 0:
        if strength >= 0.66 or (strength >= 0.46 and ctx.r < 0.35) or ctx.r < 0.15:
            pref: tuple[AbstractActionId, ...] = (
                (ACT_RAISE_LARGE, ACT_RAISE_MED, ACT_RAISE_SMALL, ACT_ALL_IN)
                if strength >= 0.72
                else (ACT_RAISE_SMALL, ACT_RAISE_MED, ACT_CHECK_CALL)
            )
            return _pick_first_legal(ctx.mask, pref)
        return ACT_CHECK_CALL
    if strength >= 0.78 and ctx.r < 0.65:
        return _pick_first_legal(
            ctx.mask, (ACT_RAISE_LARGE, ACT_RAISE_POT, ACT_ALL_IN, ACT_CHECK_CALL)
        )
    if strength >= ctx.pot_odds + 0.15:
        return ACT_CHECK_CALL
    return ACT_FOLD if ctx.mask[ACT_FOLD] else ACT_CHECK_CALL


_ARCHETYPE_POLICIES: dict[ArchetypeStyle, _ArchetypePolicy] = {
    "random": _ArchetypePolicy(preflop=_act_random, postflop=_act_random),
    "station": _ArchetypePolicy(preflop=_act_station, postflop=_act_station),
    "nit": _ArchetypePolicy(preflop=_act_nit_preflop, postflop=_act_nit_postflop),
    "maniac": _ArchetypePolicy(preflop=_act_maniac_preflop, postflop=_act_maniac_postflop),
    "tag_rec": _ArchetypePolicy(preflop=_act_tag_rec_preflop, postflop=_act_tag_rec_postflop),
}


class ScriptedAgent:
    """Configurable recreational player archetype."""

    def __init__(self, style: ArchetypeStyle) -> None:
        self.style: ArchetypeStyle = style
        self._policy = _ARCHETYPE_POLICIES[style]

    def _act_one(self, st: NLHEState, rng: np.random.Generator) -> AbstractActionId:
        mask = st.legal_actions().mask()
        s = st.acting_seat
        to_call = max(0, st.current_bet - st.street_bets[s])
        pot_odds = to_call / max(st.pot + to_call, 1)
        ctx = _DecisionCtx(st, mask, s, to_call, pot_odds, float(rng.random()), rng)
        return self._policy.preflop(ctx) if st.street == 0 else self._policy.postflop(ctx)

    def act_batch(
        self, states: list[NLHEState], rng: np.random.Generator
    ) -> list[AbstractActionId]:
        return [self._act_one(st, rng) for st in states]
