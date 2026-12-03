"""Modern Poker Theory (Michael Acevedo) 6-max 100 BB GTO Preflop Alignment Benchmark."""

from __future__ import annotations

import json
import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import numpy as np

from deepcfr.games.abstraction import ACT_ALL_IN, ACT_CHECK_CALL, ACT_FOLD, NUM_ACTIONS
from deepcfr.games.cards import RANK_TO_INT, CardId
from deepcfr.games.nlhe6max import (
    BIG_BLIND,
    FOLD_ACTION,
    NLHEState,
    RaiseAction,
    apply_concrete_action,
    deal_hand,
)

POS_SEAT = {
    "BTN": 0,
    "SB": 1,
    "BB": 2,
    "LJ": 3,
    "HJ": 4,
    "CO": 5,
}
PREFLOP_ORDER = ("LJ", "HJ", "CO", "BTN", "SB", "BB")


@dataclass(frozen=True, slots=True)
class _PairHand:
    rank: int

    def __post_init__(self) -> None:
        if not (0 <= self.rank <= 12):
            raise ValueError(f"invalid pair rank: {self.rank}")

    @property
    def combos(self) -> int:
        return 6

    def representative_hole(self) -> tuple[CardId, CardId]:
        return (CardId(self.rank * 4), CardId(self.rank * 4 + 1))


@dataclass(frozen=True, slots=True)
class _NonPairHand:
    high_rank: int
    low_rank: int
    suited: bool

    def __post_init__(self) -> None:
        if not (0 <= self.low_rank < self.high_rank <= 12):
            raise ValueError(f"invalid non-pair ranks: {self.high_rank}, {self.low_rank}")

    @property
    def combos(self) -> int:
        return 4 if self.suited else 12

    def representative_hole(self) -> tuple[CardId, CardId]:
        second_suit = 0 if self.suited else 1
        return (CardId(self.high_rank * 4), CardId(self.low_rank * 4 + second_suit))


_HandClass = _PairHand | _NonPairHand


def _parse_hand_class(hand_name: str) -> _HandClass:
    if len(hand_name) == 2 and hand_name[0] in RANK_TO_INT and hand_name[0] == hand_name[1]:
        return _PairHand(rank=RANK_TO_INT[hand_name[0]])
    if (
        len(hand_name) == 3
        and hand_name[0] in RANK_TO_INT
        and hand_name[1] in RANK_TO_INT
        and RANK_TO_INT[hand_name[0]] > RANK_TO_INT[hand_name[1]]
        and hand_name[2] in ("s", "o")
    ):
        return _NonPairHand(
            high_rank=RANK_TO_INT[hand_name[0]],
            low_rank=RANK_TO_INT[hand_name[1]],
            suited=hand_name[2] == "s",
        )
    raise ValueError(f"invalid 169-class hand label: {hand_name!r}")


RfiPosition = Literal["LJ", "HJ", "CO", "BTN", "SB"]
SixMaxPosition = Literal["LJ", "HJ", "CO", "BTN", "SB", "BB"]

_RFI_POSITIONS: dict[str, RfiPosition] = {
    "LJ": "LJ",
    "HJ": "HJ",
    "CO": "CO",
    "BTN": "BTN",
    "SB": "SB",
}
_SIX_MAX_POSITIONS: dict[str, SixMaxPosition] = {
    **_RFI_POSITIONS,
    "BB": "BB",
}


@dataclass(frozen=True, slots=True)
class _RfiScenario:
    hero_pos: RfiPosition


@dataclass(frozen=True, slots=True)
class _VsOpenScenario:
    hero_pos: SixMaxPosition
    villain_pos: SixMaxPosition


@dataclass(frozen=True, slots=True)
class _VsThreeBetScenario:
    hero_pos: SixMaxPosition
    villain_pos: SixMaxPosition


_PreflopScenario = _RfiScenario | _VsOpenScenario | _VsThreeBetScenario


def _parse_scenario(chart_key: str) -> _PreflopScenario:
    rfi_pos = _RFI_POSITIONS.get(chart_key)
    if rfi_pos is not None:
        return _RfiScenario(hero_pos=rfi_pos)

    parts = chart_key.split("_")
    if len(parts) == 4 and parts[1] == "VS" and parts[3] == "OPEN":
        hero_pos = _SIX_MAX_POSITIONS.get(parts[0])
        villain_pos = _SIX_MAX_POSITIONS.get(parts[2])
        if (
            hero_pos is not None
            and villain_pos is not None
            and PREFLOP_ORDER.index(villain_pos) < PREFLOP_ORDER.index(hero_pos)
        ):
            return _VsOpenScenario(hero_pos=hero_pos, villain_pos=villain_pos)

    if len(parts) == 3 and parts[1] == "RAISE":
        hero_pos = _SIX_MAX_POSITIONS.get(parts[0])
        villain_pos = _SIX_MAX_POSITIONS.get(parts[2])
        if (
            hero_pos is not None
            and villain_pos is not None
            and PREFLOP_ORDER.index(hero_pos) < PREFLOP_ORDER.index(villain_pos)
        ):
            return _VsThreeBetScenario(hero_pos=hero_pos, villain_pos=villain_pos)

    raise ValueError(f"Unsupported preflop chart scenario: {chart_key!r}")


def _build_scenario_state(  # noqa: C901
    scenario: _PreflopScenario, hero_hole: tuple[CardId, CardId]
) -> NLHEState:
    stacks = [100 * BIG_BLIND] * 6
    used = {hero_hole[0], hero_hole[1]}
    rem = [CardId(c) for c in range(52) if c not in used]
    holes: list[tuple[CardId, CardId]] = []
    ptr = 0

    def make_state(hero_seat: int) -> NLHEState:
        nonlocal ptr
        holes.clear()
        for s in range(6):
            if s == hero_seat:
                holes.append(hero_hole)
            else:
                holes.append((rem[ptr], rem[ptr + 1]))
                ptr += 2
        board = (rem[ptr], rem[ptr + 1], rem[ptr + 2], rem[ptr + 3], rem[ptr + 4])
        return deal_hand(button=0, stacks=stacks, hole=holes, board=board)

    if isinstance(scenario, _RfiScenario):
        st = make_state(POS_SEAT[scenario.hero_pos])
        for pos in PREFLOP_ORDER:
            if pos == scenario.hero_pos:
                break
            apply_concrete_action(st, FOLD_ACTION, in_place=True)
        return st

    if isinstance(scenario, _VsOpenScenario):
        st = make_state(POS_SEAT[scenario.hero_pos])
        open_to = 300 if scenario.villain_pos == "SB" else 250
        for pos in PREFLOP_ORDER:
            if pos == scenario.hero_pos:
                break
            if pos == scenario.villain_pos:
                apply_concrete_action(st, RaiseAction(to=open_to), in_place=True)
            else:
                apply_concrete_action(st, FOLD_ACTION, in_place=True)
        return st

    st = make_state(POS_SEAT[scenario.hero_pos])
    open_to = 300 if scenario.hero_pos == "SB" else 250
    threebet_to = 1050 if scenario.villain_pos in ("SB", "BB") else 750
    for pos in PREFLOP_ORDER:
        if pos == scenario.hero_pos:
            apply_concrete_action(st, RaiseAction(to=open_to), in_place=True)
        elif pos == scenario.villain_pos:
            apply_concrete_action(st, RaiseAction(to=threebet_to), in_place=True)
        else:
            apply_concrete_action(st, FOLD_ACTION, in_place=True)
    while not st.is_terminal and st.acting_seat != POS_SEAT[scenario.hero_pos]:
        apply_concrete_action(st, FOLD_ACTION, in_place=True)
    if st.is_terminal or st.acting_seat != POS_SEAT[scenario.hero_pos]:
        raise RuntimeError(f"Scenario {scenario!r} did not reach hero seat {scenario.hero_pos}")
    return st


@dataclass
class SpotAlignment:
    chart_key: str
    mean_l1: float
    top1_agreement: float
    bot_vpip: float
    ref_vpip: float
    bot_allin_freq: float


@dataclass
class PreflopBenchmarkReport:
    spots: list[SpotAlignment]
    overall_l1: float
    overall_top1: float
    overall_allin_freq: float


DEFAULT_BENCHMARK_SPOTS = (
    "LJ",
    "HJ",
    "CO",
    "BTN",
    "SB",
    "CO_VS_LJ_OPEN",
    "BTN_VS_CO_OPEN",
    "BB_VS_BTN_OPEN",
    "BB_VS_LJ_OPEN",
    "SB_VS_BTN_OPEN",
    "BTN_RAISE_BB",
    "CO_RAISE_BTN",
    "LJ_RAISE_CO",
)


ChartActionKind = Literal["fold", "call", "raise"]

_FOLD_LABELS = frozenset({"fold"})
_CALL_LABELS = frozenset({"call", "limp", "check"})
_RAISE_LABELS = frozenset(
    {"raise", "open", "3bet", "4bet", "5bet", "allin", "all-in", "jam", "shove", "bet"}
)


def _classify_chart_action(label: str) -> ChartActionKind:
    low = label.strip().lower()
    if low in _FOLD_LABELS:
        return "fold"
    if low in _CALL_LABELS:
        return "call"
    if low in _RAISE_LABELS:
        return "raise"
    raise ValueError(f"unknown chart action label: {label!r}")


@dataclass(frozen=True, slots=True)
class _ChartValidationRules:
    allow_zero_sum_row: bool
    expected_hand_count: int | None


_OPENING_CHART_RULES = _ChartValidationRules(allow_zero_sum_row=False, expected_hand_count=169)
_RESPONSE_CHART_RULES = _ChartValidationRules(allow_zero_sum_row=True, expected_hand_count=None)


def _load_validated_ranges(  # noqa: C901
    ranges_json_path: str | Path,
) -> dict[str, tuple[list[ChartActionKind], dict[_HandClass, list[float]]]]:
    raw = json.loads(Path(ranges_json_path).read_text())
    if not isinstance(raw, dict):
        raise ValueError("ranges JSON root must be an object")
    validated: dict[str, tuple[list[ChartActionKind], dict[_HandClass, list[float]]]] = {}
    for key, chart in raw.items():
        if not isinstance(chart, dict):
            raise ValueError(f"chart {key!r} must be an object")
        actions = chart.get("actions")
        hands = chart.get("hands")
        if (
            not isinstance(actions, list)
            or not actions
            or not all(isinstance(a, str) for a in actions)
        ):
            raise ValueError(f"chart {key!r} has invalid actions")
        classified_actions: list[ChartActionKind] = [_classify_chart_action(a) for a in actions]
        if not isinstance(hands, dict):
            raise ValueError(f"chart {key!r} has invalid hands map")
        rules = _OPENING_CHART_RULES if key in _RFI_POSITIONS else _RESPONSE_CHART_RULES
        clean_hands: dict[_HandClass, list[float]] = {}
        for hand_name, pcts in hands.items():
            hand_class = _parse_hand_class(hand_name)
            if not isinstance(pcts, list) or len(pcts) != len(classified_actions):
                raise ValueError(
                    f"chart {key!r} hand {hand_name!r} row length does not match {len(classified_actions)} actions"
                )
            vals: list[float] = []
            for pct in pcts:
                if (
                    isinstance(pct, bool)
                    or not isinstance(pct, (int, float))
                    or not math.isfinite(pct)
                    or pct < 0
                    or pct > 100
                ):
                    raise ValueError(
                        f"chart {key!r} hand {hand_name!r} has invalid frequency {pct!r}"
                    )
                vals.append(float(pct))
            row_sum = sum(vals)
            if not (rules.allow_zero_sum_row and row_sum == 0.0) and abs(row_sum - 100.0) > 1.0:
                expected = "0 or 100" if rules.allow_zero_sum_row else "100"
                raise ValueError(
                    f"chart {key!r} hand {hand_name!r} frequencies sum to {row_sum}, expected {expected}"
                )
            clean_hands[hand_class] = vals
        if rules.expected_hand_count is not None and len(clean_hands) != rules.expected_hand_count:
            raise ValueError(
                f"chart {key!r} has {len(clean_hands)} hands, expected {rules.expected_hand_count}"
            )
        validated[key] = (classified_actions, clean_hands)
    return validated


def evaluate_acevedo_preflop(  # noqa: C901
    policy_fn: Callable[[list[NLHEState]], np.ndarray],
    ranges_json_path: str | Path,
    spots: tuple[str, ...] = DEFAULT_BENCHMARK_SPOTS,
) -> PreflopBenchmarkReport:
    data = _load_validated_ranges(ranges_json_path)
    spot_results: list[SpotAlignment] = []

    selected: list[
        tuple[str, _PreflopScenario, list[ChartActionKind], dict[_HandClass, list[float]]]
    ] = []
    for key in spots:
        if key not in data:
            raise ValueError(f"Requested preflop chart {key!r} not found in {ranges_json_path}")
        actions_order, hands_map = data[key]
        selected.append((key, _parse_scenario(key), actions_order, hands_map))

    for key, scenario, actions_order, hands_map in selected:
        states: list[NLHEState] = []
        ref_triples: list[tuple[float, float, float]] = []
        combos: list[int] = []

        for hand_class, pcts in hands_map.items():
            f_p, c_p, r_p = 0.0, 0.0, 0.0
            for act_kind, pct in zip(actions_order, pcts, strict=True):
                p = pct / 100.0
                if act_kind == "fold":
                    f_p += p
                elif act_kind == "call":
                    c_p += p
                else:
                    r_p += p
            tot = f_p + c_p + r_p
            if tot <= 1e-6:
                continue
            f_p, c_p, r_p = f_p / tot, c_p / tot, r_p / tot

            st = _build_scenario_state(scenario, hand_class.representative_hole())
            states.append(st)
            ref_triples.append((f_p, c_p, r_p))
            combos.append(hand_class.combos)

        if not states:
            raise ValueError(f"Preflop chart {key!r} contains no active hands")

        probs = np.asarray(policy_fn(states), dtype=np.float64)
        if probs.shape != (len(states), NUM_ACTIONS):
            raise ValueError(
                f"Expected policy output shape {(len(states), NUM_ACTIONS)}, got {probs.shape}"
            )
        if not np.isfinite(probs).all() or bool((probs < 0.0).any()):
            raise ValueError(
                f"Policy output for spot {key!r} contains negative or non-finite probabilities"
            )
        if not np.allclose(probs.sum(axis=1), 1.0, atol=1e-3):
            raise ValueError(f"Policy output for spot {key!r} rows do not sum to 1")
        total_w = float(sum(combos))
        l1_sum = 0.0
        top1_sum = 0.0
        bot_vpip_sum = 0.0
        ref_vpip_sum = 0.0
        allin_sum = 0.0

        for idx, (ref_f, ref_c, ref_r) in enumerate(ref_triples):
            w = float(combos[idx])
            row = probs[idx]
            bot_f = float(row[ACT_FOLD])
            bot_c = float(row[ACT_CHECK_CALL])
            bot_r = float(row[2:].sum())
            bot_ai = float(row[ACT_ALL_IN])

            l1 = abs(bot_f - ref_f) + abs(bot_c - ref_c) + abs(bot_r - ref_r)
            bot_top = int(np.argmax([bot_f, bot_c, bot_r]))
            ref_top = int(np.argmax([ref_f, ref_c, ref_r]))

            l1_sum += w * l1
            top1_sum += w * (1.0 if bot_top == ref_top else 0.0)
            bot_vpip_sum += w * (bot_c + bot_r)
            ref_vpip_sum += w * (ref_c + ref_r)
            allin_sum += w * bot_ai

        spot_results.append(
            SpotAlignment(
                chart_key=key,
                mean_l1=l1_sum / total_w,
                top1_agreement=top1_sum / total_w,
                bot_vpip=bot_vpip_sum / total_w,
                ref_vpip=ref_vpip_sum / total_w,
                bot_allin_freq=allin_sum / total_w,
            )
        )

    if not spot_results:
        raise ValueError("no benchmark spots matched ranges JSON")

    return PreflopBenchmarkReport(
        spots=spot_results,
        overall_l1=float(np.mean([s.mean_l1 for s in spot_results])),
        overall_top1=float(np.mean([s.top1_agreement for s in spot_results])),
        overall_allin_freq=float(np.mean([s.bot_allin_freq for s in spot_results])),
    )
