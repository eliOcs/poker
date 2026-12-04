"""GPU-batched concrete-action evaluation suite for off-tree human lines, short stacks, and H2H."""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Literal, Protocol

import numpy as np

from deepcfr.evaluator import run_duplicate_6max_games, sample_abstract_actions
from deepcfr.games.abstraction import (
    can_seat_fold,
    can_seat_raise,
    min_raise_to_amount,
)
from deepcfr.games.nlhe6max import (
    abstract_action_to_concrete,
    apply_concrete_action,
    sample_random_hands,
)
from deepcfr.games.nlhe6max_state import (
    CALL_ACTION,
    FOLD_ACTION,
    NUM_SEATS,
    ActiveSeat,
    ConcreteAction,
    NLHEState,
    RaiseAction,
    StackMode,
    WithPreflopAggressor,
)
from deepcfr.policy import DeepCFRPolicy
from deepcfr.scripted_opponents import postflop_heuristic_strength, preflop_strength_score
from deepcfr.serve import PROB_CUTOFF

OffTreeStyle = Literal[
    "limp_trapper",
    "offtree_preflop",
    "offtree_postflop",
    "donk_multiway",
    "concrete_station",
]
OffTreePoolName = Literal[
    "limp_trapper",
    "offtree_preflop",
    "offtree_postflop",
    "donk_multiway",
    "concrete_station",
    "home_game_mix",
]

HOME_GAME_MIX_LINEUP: tuple[OffTreeStyle, ...] = (
    "limp_trapper",
    "offtree_preflop",
    "offtree_postflop",
    "donk_multiway",
    "concrete_station",
)

_OFFTREE_POOL_BY_NAME: dict[str, OffTreePoolName] = {
    "limp_trapper": "limp_trapper",
    "offtree_preflop": "offtree_preflop",
    "offtree_postflop": "offtree_postflop",
    "donk_multiway": "donk_multiway",
    "concrete_station": "concrete_station",
    "home_game_mix": "home_game_mix",
}


def off_tree_styles_for(pool: OffTreePoolName) -> tuple[OffTreeStyle, ...]:
    if pool == "home_game_mix":
        return HOME_GAME_MIX_LINEUP
    return (pool,) * (NUM_SEATS - 1)


def parse_offtree_pool_name(name: str) -> OffTreePoolName:
    pool = _OFFTREE_POOL_BY_NAME.get(name)
    if pool is None:
        raise ValueError(f"Unknown off-tree opponent pool: {name!r}")
    return pool


class ConcreteBatchAgent(Protocol):
    def act_batch(
        self, states: list[NLHEState], rng: np.random.Generator
    ) -> list[ConcreteAction]: ...


def _prune_probs(probs: np.ndarray, cutoff: float) -> np.ndarray:
    if cutoff <= 0.0:
        return probs
    kept = np.where(probs >= cutoff, probs, 0.0)
    sums = kept.sum(axis=1, keepdims=True)
    if bool((sums <= 0.0).any()):
        raise RuntimeError(f"Policy produced no legal choice above probability cutoff {cutoff}")
    return kept / sums


class NeuralConcreteAgent:
    """Batched GPU policy agent producing concrete actions with production-matching tail pruning."""

    def __init__(
        self,
        policy: DeepCFRPolicy,
        *,
        prob_cutoff: float = PROB_CUTOFF,
    ) -> None:
        self.policy = policy
        self.prob_cutoff = prob_cutoff

    def act_batch(self, states: list[NLHEState], rng: np.random.Generator) -> list[ConcreteAction]:
        legals = [st.legal_actions() for st in states]
        probs = self.policy.predict_batch_with_legals(states, legals)
        pruned = _prune_probs(probs, self.prob_cutoff)
        chosen_ids = sample_abstract_actions(pruned, rng)
        return [
            abstract_action_to_concrete(st, act_id, legal)
            for st, act_id, legal in zip(states, chosen_ids, legals, strict=True)
        ]


def _legal_raise_to(state: NLHEState, seat: int, desired_to: int) -> ConcreteAction:
    seat_st = state.seats[seat]
    if not isinstance(seat_st, ActiveSeat):
        raise RuntimeError(f"Expected active seat at index {seat}, got {seat_st!r}")
    seat_bet = state.street_bets[seat]
    if not can_seat_raise(state.can_reopen(seat), seat_st.stack, state.current_bet, seat_bet):
        return CALL_ACTION
    all_in_to = seat_bet + seat_st.stack
    min_to = min_raise_to_amount(state.current_bet, state.last_raise_size, state.big_blind)
    if all_in_to <= min_to:
        return RaiseAction(to=all_in_to)
    snapped = max(min_to, int(round(desired_to / 50.0) * 50))
    if snapped >= round(seat_bet + 0.88 * seat_st.stack) or snapped >= all_in_to:
        return RaiseAction(to=all_in_to)
    return RaiseAction(to=snapped)


def _fold_or_check(state: NLHEState, seat: int) -> ConcreteAction:
    if can_seat_fold(state.current_bet, state.street_bets[seat]):
        return FOLD_ACTION
    return CALL_ACTION


def _tag_postflop_concrete(state: NLHEState, seat: int, rng: np.random.Generator) -> ConcreteAction:
    strength = postflop_heuristic_strength(state, seat)
    to_call = max(0, state.current_bet - state.street_bets[seat])
    pot_after_call = state.pot + to_call
    pot_odds = to_call / max(pot_after_call, 1)
    r = float(rng.random())

    if to_call == 0:
        if strength >= 0.72:
            return _legal_raise_to(state, seat, round(0.75 * state.pot))
        if strength >= 0.56 or (strength >= 0.44 and r < 0.35) or r < 0.12:
            return _legal_raise_to(state, seat, round(0.45 * state.pot))
        return CALL_ACTION
    if strength >= 0.80 and r < 0.60:
        return _legal_raise_to(state, seat, state.current_bet + round(0.75 * pot_after_call))
    if strength >= pot_odds + 0.14:
        return CALL_ACTION
    return _fold_or_check(state, seat)


def _limp_trapper_unopened(
    state: NLHEState, seat: int, s: float, r: float, to_call: int
) -> ConcreteAction:
    if to_call == 0:
        if s >= 0.74:
            return _legal_raise_to(state, seat, state.current_bet + state.pot)
        return CALL_ACTION
    if s >= 0.84 and r < 0.45:
        return CALL_ACTION
    if s >= 0.74:
        return _legal_raise_to(state, seat, round(3.0 * state.big_blind))
    if s >= 0.40:
        return CALL_ACTION
    return FOLD_ACTION


def _limp_trapper_preflop(state: NLHEState, seat: int, rng: np.random.Generator) -> ConcreteAction:
    r = float(rng.random())
    s = preflop_strength_score(state.hole[seat])
    to_call = max(0, state.current_bet - state.street_bets[seat])
    pot_odds = to_call / max(state.pot + to_call, 1)
    if state.raises_this_street == 0:
        return _limp_trapper_unopened(state, seat, s, r, to_call)
    if state.raises_this_street == 1:
        if s >= 0.84:
            return _legal_raise_to(state, seat, round(3.2 * state.current_bet))
        if s >= 0.50 and pot_odds <= 0.38:
            return CALL_ACTION
        return _fold_or_check(state, seat)
    if s >= 0.86:
        return _legal_raise_to(state, seat, state.street_bets[seat] + state.seat_stack(seat))
    if s >= 0.76 and pot_odds <= 0.35:
        return CALL_ACTION
    return _fold_or_check(state, seat)


def _offtree_preflop_unopened(
    state: NLHEState, seat: int, eff_s: float, r: float, to_call: int
) -> ConcreteAction:
    if eff_s >= 0.62:
        open_mult = 2.0 if r < 0.45 else (4.5 if r < 0.75 else 5.5)
        if state.has_preflop_call:
            open_mult = max(open_mult, 4.0)
        return _legal_raise_to(state, seat, round(open_mult * state.big_blind))
    if to_call == 0:
        return CALL_ACTION
    if eff_s >= 0.50 and r < 0.30:
        return CALL_ACTION
    return FOLD_ACTION


def _offtree_preflop_preflop(
    state: NLHEState, seat: int, rng: np.random.Generator
) -> ConcreteAction:
    r = float(rng.random())
    bb = state.big_blind
    s = preflop_strength_score(state.hole[seat])
    rel_pos = (seat - state.button) % state.num_seats
    pos_adj = 0.11 if rel_pos == 0 else (0.06 if rel_pos == 5 else (0.02 if rel_pos == 4 else 0.0))
    eff_s = s + pos_adj
    to_call = max(0, state.current_bet - state.street_bets[seat])
    pot_odds = to_call / max(state.pot + to_call, 1)
    if state.raises_this_street == 0:
        return _offtree_preflop_unopened(state, seat, eff_s, r, to_call)
    if state.raises_this_street == 1:
        if s >= 0.78:
            if r < 0.50:
                target = min_raise_to_amount(state.current_bet, state.last_raise_size, bb)
            else:
                target = max(
                    round(4.5 * state.current_bet), state.current_bet + state.pot + to_call
                )
            return _legal_raise_to(state, seat, target)
        if eff_s >= 0.55 and pot_odds <= 0.40:
            return CALL_ACTION
        return _fold_or_check(state, seat)
    if s >= 0.86:
        target = (
            min_raise_to_amount(state.current_bet, state.last_raise_size, bb)
            if r < 0.45
            else state.street_bets[seat] + state.seat_stack(seat)
        )
        return _legal_raise_to(state, seat, target)
    if s >= 0.74 and pot_odds <= 0.36:
        return CALL_ACTION
    return _fold_or_check(state, seat)


def _standard_tag_preflop(state: NLHEState, seat: int, _rng: np.random.Generator) -> ConcreteAction:
    bb = state.big_blind
    s = preflop_strength_score(state.hole[seat])
    rel_pos = (seat - state.button) % state.num_seats
    pos_adj = 0.10 if rel_pos == 0 else (0.06 if rel_pos == 5 else 0.0)
    eff_s = s + pos_adj
    to_call = max(0, state.current_bet - state.street_bets[seat])
    pot_odds = to_call / max(state.pot + to_call, 1)
    if state.raises_this_street == 0:
        if eff_s >= 0.64:
            return _legal_raise_to(state, seat, round(2.5 * bb))
        if to_call == 0:
            return CALL_ACTION
        return FOLD_ACTION
    if state.raises_this_street == 1:
        if s >= 0.80:
            return _legal_raise_to(state, seat, round(3.0 * state.current_bet))
        if eff_s >= 0.58 and pot_odds <= 0.36:
            return CALL_ACTION
        return _fold_or_check(state, seat)
    if s >= 0.88:
        return _legal_raise_to(state, seat, state.street_bets[seat] + state.seat_stack(seat))
    if s >= 0.78 and pot_odds <= 0.34:
        return CALL_ACTION
    return _fold_or_check(state, seat)


def _offtree_postflop_postflop(
    state: NLHEState, seat: int, rng: np.random.Generator
) -> ConcreteAction:
    r = float(rng.random())
    bb = state.big_blind
    strength = postflop_heuristic_strength(state, seat)
    to_call = max(0, state.current_bet - state.street_bets[seat])
    pot_after_call = state.pot + to_call
    pot_odds = to_call / max(pot_after_call, 1)

    if to_call == 0:
        if strength >= 0.72:
            if r < 0.35:
                return _legal_raise_to(state, seat, max(bb, round(0.20 * state.pot)))
            return _legal_raise_to(state, seat, round(0.66 * state.pot))
        if strength >= 0.45 or r < 0.30:
            if r < 0.50:
                return _legal_raise_to(state, seat, bb)
            return _legal_raise_to(state, seat, max(bb, round(0.20 * state.pot)))
        return CALL_ACTION

    if (strength >= 0.72 and r < 0.65) or (strength >= 0.46 and state.street <= 2 and r < 0.22):
        min_to = min_raise_to_amount(state.current_bet, state.last_raise_size, bb)
        target = min_to if r < 0.75 else state.current_bet + round(0.75 * pot_after_call)
        return _legal_raise_to(state, seat, target)
    if strength >= pot_odds + 0.12:
        return CALL_ACTION
    return _fold_or_check(state, seat)


def _donk_multiway_preflop(
    state: NLHEState, seat: int, _rng: np.random.Generator
) -> ConcreteAction:
    bb = state.big_blind
    s = preflop_strength_score(state.hole[seat])
    rel_pos = (seat - state.button) % state.num_seats
    pos_adj = 0.08 if rel_pos == 0 else (0.04 if rel_pos == 5 else 0.0)
    eff_s = s + pos_adj
    to_call = max(0, state.current_bet - state.street_bets[seat])
    pot_odds = to_call / max(state.pot + to_call, 1)
    if state.raises_this_street == 0:
        if eff_s >= 0.66:
            return _legal_raise_to(state, seat, round(2.5 * bb))
        if to_call == 0:
            return CALL_ACTION
        if eff_s >= 0.46:
            return CALL_ACTION
        return FOLD_ACTION
    if state.raises_this_street == 1:
        if s >= 0.84:
            return _legal_raise_to(state, seat, round(3.0 * state.current_bet))
        if eff_s >= 0.46 and pot_odds <= 0.42:
            return CALL_ACTION
        return _fold_or_check(state, seat)
    if s >= 0.88:
        return _legal_raise_to(state, seat, state.street_bets[seat] + state.seat_stack(seat))
    if s >= 0.72 and pot_odds <= 0.38:
        return CALL_ACTION
    return _fold_or_check(state, seat)


def _donk_multiway_postflop(
    state: NLHEState, seat: int, rng: np.random.Generator
) -> ConcreteAction:
    r = float(rng.random())
    bb = state.big_blind
    strength = postflop_heuristic_strength(state, seat)
    to_call = max(0, state.current_bet - state.street_bets[seat])
    pot_after_call = state.pot + to_call
    pot_odds = to_call / max(pot_after_call, 1)
    is_pfr = isinstance(state.aggressors, WithPreflopAggressor) and state.aggressors.preflop == seat

    if to_call == 0:
        if not is_pfr and state.street in (1, 2) and (strength >= 0.44 or r < 0.25):
            frac = 0.33 if r < 0.35 else (0.66 if r < 0.75 else 1.00)
            return _legal_raise_to(state, seat, max(bb, round(frac * state.pot)))
        return _tag_postflop_concrete(state, seat, rng)

    if strength >= 0.78 and r < 0.55:
        return _legal_raise_to(state, seat, state.current_bet + round(0.75 * pot_after_call))
    if strength >= pot_odds + 0.12:
        return CALL_ACTION
    return _fold_or_check(state, seat)


def _act_concrete_station(state: NLHEState, seat: int, rng: np.random.Generator) -> ConcreteAction:
    r = float(rng.random())
    to_call = max(0, state.current_bet - state.street_bets[seat])
    if to_call == 0:
        if r < 0.20:
            return _legal_raise_to(state, seat, state.big_blind)
        return CALL_ACTION
    if r < 0.05 and can_seat_fold(state.current_bet, state.street_bets[seat]):
        return FOLD_ACTION
    return CALL_ACTION


_ConcreteActionFn = Callable[[NLHEState, int, np.random.Generator], ConcreteAction]


@dataclass(frozen=True, slots=True)
class _ConcretePolicy:
    preflop: _ConcreteActionFn
    postflop: _ConcreteActionFn


_STYLE_POLICIES: dict[OffTreeStyle, _ConcretePolicy] = {
    "limp_trapper": _ConcretePolicy(preflop=_limp_trapper_preflop, postflop=_tag_postflop_concrete),
    "offtree_preflop": _ConcretePolicy(
        preflop=_offtree_preflop_preflop, postflop=_tag_postflop_concrete
    ),
    "offtree_postflop": _ConcretePolicy(
        preflop=_standard_tag_preflop, postflop=_offtree_postflop_postflop
    ),
    "donk_multiway": _ConcretePolicy(
        preflop=_donk_multiway_preflop, postflop=_donk_multiway_postflop
    ),
    "concrete_station": _ConcretePolicy(
        preflop=_act_concrete_station, postflop=_act_concrete_station
    ),
}


class ConcreteScriptedAgent:
    """Recreational / off-tree scripted opponent emitting unrestricted concrete chip actions."""

    def __init__(self, style: OffTreeStyle) -> None:
        self.style = style
        self._policy = _STYLE_POLICIES[style]

    def act_batch(self, states: list[NLHEState], rng: np.random.Generator) -> list[ConcreteAction]:
        return [
            (self._policy.preflop if st.street == 0 else self._policy.postflop)(
                st, st.acting_seat, rng
            )
            for st in states
        ]


@dataclass
class DetailedEvalResult:
    opponent_name: str
    hands_played: int
    mbb_per_hand: float
    ci95_mbb: float
    bb_seat_mbb: float
    stack_desc: str


def run_concrete_duplicate_eval(
    *,
    hero_agent: ConcreteBatchAgent,
    opp_pool: Sequence[ConcreteBatchAgent],
    opponent_name: str,
    num_deals: int,
    stack_mode: StackMode = "variable",
    fixed_stack_bb: float = 100.0,
    min_stack_bb: float = 20.0,
    max_stack_bb: float = 200.0,
    seed: int = 123,
) -> DetailedEvalResult:
    rng = np.random.default_rng(seed)
    base_deals = sample_random_hands(
        rng,
        num_deals,
        num_seats=NUM_SEATS,
        stack_mode=stack_mode,
        fixed_stack_bb=fixed_stack_bb,
        min_stack_bb=min_stack_bb,
        max_stack_bb=max_stack_bb,
    )
    bb_seat_of_deal = [((base.button + 2) % NUM_SEATS) for base in base_deals]
    deal_net_bb = run_duplicate_6max_games(
        base_deals=base_deals,
        hero_agent=hero_agent,
        opp_pool=opp_pool,
        apply_action=lambda st, act: apply_concrete_action(st, act, in_place=True),
        rng=rng,
    )

    per_deal_mean_bb = deal_net_bb.mean(axis=1)
    mean_mbb = float(per_deal_mean_bb.mean() * 1000.0)
    std_mbb = float(per_deal_mean_bb.std(ddof=1) * 1000.0) if num_deals > 1 else 0.0
    ci95 = 1.96 * std_mbb / math.sqrt(max(num_deals, 1))
    bb_vals = np.array(
        [deal_net_bb[d, bb_seat_of_deal[d]] for d in range(num_deals)], dtype=np.float64
    )
    bb_mbb = float(bb_vals.mean() * 1000.0)
    stack_desc = (
        f"fixed {fixed_stack_bb:.0f}bb"
        if stack_mode == "fixed"
        else f"var {min_stack_bb:.0f}-{max_stack_bb:.0f}bb"
    )
    return DetailedEvalResult(
        opponent_name=opponent_name,
        hands_played=num_deals * NUM_SEATS,
        mbb_per_hand=mean_mbb,
        ci95_mbb=ci95,
        bb_seat_mbb=bb_mbb,
        stack_desc=stack_desc,
    )


def evaluate_offtree_pool(
    hero_agent: ConcreteBatchAgent,
    pool: OffTreePoolName,
    *,
    num_deals: int = 500,
    stack_mode: StackMode = "variable",
    min_stack_bb: float = 20.0,
    max_stack_bb: float = 200.0,
    seed: int = 123,
) -> DetailedEvalResult:
    opp_pool = [ConcreteScriptedAgent(style) for style in off_tree_styles_for(pool)]
    return run_concrete_duplicate_eval(
        hero_agent=hero_agent,
        opp_pool=opp_pool,
        opponent_name=pool,
        num_deals=num_deals,
        stack_mode=stack_mode,
        min_stack_bb=min_stack_bb,
        max_stack_bb=max_stack_bb,
        seed=seed,
    )


def evaluate_concrete_h2h(
    focal_agent: ConcreteBatchAgent,
    field_agent: ConcreteBatchAgent,
    *,
    opponent_name: str = "baseline",
    num_deals: int = 1000,
    stack_mode: StackMode = "variable",
    fixed_stack_bb: float = 100.0,
    min_stack_bb: float = 20.0,
    max_stack_bb: float = 200.0,
    seed: int = 123,
) -> tuple[DetailedEvalResult, DetailedEvalResult, float, float]:
    """Play balanced duplicate H2H (1v5 and 5v1) and return (r_1v5, r_5v1_from_focal, avg_mbb, avg_ci95)."""
    r1 = run_concrete_duplicate_eval(
        hero_agent=focal_agent,
        opp_pool=[field_agent],
        opponent_name=f"1v5_{opponent_name}",
        num_deals=num_deals,
        stack_mode=stack_mode,
        fixed_stack_bb=fixed_stack_bb,
        min_stack_bb=min_stack_bb,
        max_stack_bb=max_stack_bb,
        seed=seed,
    )
    r2_raw = run_concrete_duplicate_eval(
        hero_agent=field_agent,
        opp_pool=[focal_agent],
        opponent_name=f"5v1_{opponent_name}",
        num_deals=num_deals,
        stack_mode=stack_mode,
        fixed_stack_bb=fixed_stack_bb,
        min_stack_bb=min_stack_bb,
        max_stack_bb=max_stack_bb,
        seed=seed + 1000,
    )
    r2 = DetailedEvalResult(
        opponent_name=r2_raw.opponent_name,
        hands_played=r2_raw.hands_played,
        mbb_per_hand=-r2_raw.mbb_per_hand,
        ci95_mbb=r2_raw.ci95_mbb,
        bb_seat_mbb=-r2_raw.bb_seat_mbb,
        stack_desc=r2_raw.stack_desc,
    )
    avg_mbb = 0.5 * (r1.mbb_per_hand + r2.mbb_per_hand)
    avg_ci = 0.5 * math.sqrt(r1.ci95_mbb**2 + r2.ci95_mbb**2)
    return r1, r2, avg_mbb, avg_ci
