"""Acevedo / Modern Poker Theory informed action abstraction for variable-stack 6-max NLHE."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

Street = Literal[0, 1, 2, 3]
RaiseActionId = Literal[2, 3, 4, 5, 6, 7]
AbstractActionId = Literal[0, 1] | RaiseActionId
NUM_ACTIONS = 8

ACT_FOLD: Literal[0] = 0
ACT_CHECK_CALL: Literal[1] = 1
ACT_RAISE_SMALL: Literal[2] = 2
ACT_RAISE_MED: Literal[3] = 3
ACT_RAISE_LARGE: Literal[4] = 4
ACT_RAISE_POT: Literal[5] = 5
ACT_RAISE_OVERBET: Literal[6] = 6
ACT_ALL_IN: Literal[7] = 7

ACTION_NAMES = (
    "fold",
    "check_call",
    "raise_small",
    "raise_med",
    "raise_large",
    "raise_pot",
    "raise_overbet",
    "all_in",
)

MAX_RAISES_PER_STREET = 4


@dataclass(frozen=True, slots=True)
class LegalFold:
    action_id: Literal[0] = ACT_FOLD


@dataclass(frozen=True, slots=True)
class LegalCheckCall:
    action_id: Literal[1] = ACT_CHECK_CALL


@dataclass(frozen=True, slots=True)
class LegalRaise:
    action_id: RaiseActionId
    raise_to: int

    def __post_init__(self) -> None:
        if self.raise_to <= 0:
            raise ValueError(f"legal raise requires positive raise_to, got {self.raise_to}")


LegalAction = LegalFold | LegalCheckCall | LegalRaise


ABSTRACT_ACTION_IDS: tuple[AbstractActionId, ...] = (
    ACT_FOLD,
    ACT_CHECK_CALL,
    ACT_RAISE_SMALL,
    ACT_RAISE_MED,
    ACT_RAISE_LARGE,
    ACT_RAISE_POT,
    ACT_RAISE_OVERBET,
    ACT_ALL_IN,
)


@dataclass(frozen=True, slots=True)
class LegalActionSet:
    actions: tuple[LegalAction, ...]

    def mask(self) -> list[bool]:
        m = [False] * NUM_ACTIONS
        for act in self.actions:
            m[act.action_id] = True
        return m

    def raises(self) -> tuple[LegalRaise, ...]:
        return tuple(act for act in self.actions if isinstance(act, LegalRaise))

    def raise_to_for(self, action_id: RaiseActionId) -> int:
        for act in self.actions:
            if isinstance(act, LegalRaise) and act.action_id == action_id:
                return act.raise_to
        raise ValueError(f"Illegal or masked-out raise action index {action_id}")


def can_seat_fold(current_bet: int, seat_bet: int) -> bool:
    return current_bet > seat_bet


def can_seat_raise(can_reopen: bool, seat_stack: int, current_bet: int, seat_bet: int) -> bool:
    to_call = max(0, current_bet - seat_bet)
    return can_reopen and seat_stack > to_call


def min_raise_to_amount(current_bet: int, last_raise_size: int, big_blind: int) -> int:
    if current_bet == 0:
        return big_blind
    return current_bet + max(big_blind, last_raise_size)


def compute_legal_actions(
    *,
    street: Street,
    pot: int,
    current_bet: int,
    last_raise_size: int,
    seat_bet: int,
    seat_stack: int,
    big_blind: int,
    raises_this_street: int,
    can_reopen: bool,
) -> LegalActionSet:
    """Compute legal abstract actions with required concrete raise-to amounts (in chips)."""
    actions: list[LegalAction] = []

    to_call = max(0, current_bet - seat_bet)
    all_in_to = seat_bet + seat_stack

    if can_seat_fold(current_bet, seat_bet):
        actions.append(LegalFold())
    actions.append(LegalCheckCall())

    if not can_seat_raise(can_reopen, seat_stack, current_bet, seat_bet):
        return LegalActionSet(tuple(actions))

    min_raise_to = min_raise_to_amount(current_bet, last_raise_size, big_blind)

    if raises_this_street >= MAX_RAISES_PER_STREET:
        return LegalActionSet(tuple(actions))

    if all_in_to <= min_raise_to:
        actions.append(LegalRaise(action_id=ACT_ALL_IN, raise_to=all_in_to))
        return LegalActionSet(tuple(actions))

    pot_after_call = pot + to_call

    candidates: dict[RaiseActionId, int] = {}
    if street == 0:
        if raises_this_street == 0:
            candidates[ACT_RAISE_SMALL] = int(round(2.5 * big_blind))
            candidates[ACT_RAISE_MED] = int(round(3.0 * big_blind))
            candidates[ACT_RAISE_LARGE] = int(round(4.0 * big_blind))
            candidates[ACT_RAISE_POT] = current_bet + pot_after_call
        elif raises_this_street == 1:
            candidates[ACT_RAISE_SMALL] = int(round(3.0 * current_bet))
            candidates[ACT_RAISE_MED] = int(round(4.0 * current_bet))
            candidates[ACT_RAISE_LARGE] = int(round(5.0 * current_bet))
            candidates[ACT_RAISE_POT] = current_bet + pot_after_call
        else:
            candidates[ACT_RAISE_SMALL] = int(round(2.2 * current_bet))
            candidates[ACT_RAISE_MED] = int(round(2.8 * current_bet))
            candidates[ACT_RAISE_LARGE] = int(round(3.5 * current_bet))
    else:
        candidates[ACT_RAISE_SMALL] = current_bet + int(round(0.33 * pot_after_call))
        candidates[ACT_RAISE_MED] = current_bet + int(round(0.50 * pot_after_call))
        candidates[ACT_RAISE_LARGE] = current_bet + int(round(0.75 * pot_after_call))
        candidates[ACT_RAISE_POT] = current_bet + pot_after_call
        candidates[ACT_RAISE_OVERBET] = current_bet + int(round(1.50 * pot_after_call))

    accepted_amounts: list[int] = []
    near_all_in_threshold = seat_bet + int(round(0.85 * seat_stack))

    raise_slots: tuple[RaiseActionId, ...] = (
        ACT_RAISE_SMALL,
        ACT_RAISE_MED,
        ACT_RAISE_LARGE,
        ACT_RAISE_POT,
        ACT_RAISE_OVERBET,
    )
    for act_id in raise_slots:
        raw_to = candidates.get(act_id)
        if raw_to is None:
            continue
        amt = max(min_raise_to, raw_to)
        if amt >= near_all_in_threshold or amt >= all_in_to:
            continue
        if any(abs(amt - prev) <= max(big_blind // 2, int(0.12 * prev)) for prev in accepted_amounts):
            continue
        actions.append(LegalRaise(action_id=act_id, raise_to=amt))
        accepted_amounts.append(amt)

    actions.append(LegalRaise(action_id=ACT_ALL_IN, raise_to=all_in_to))
    return LegalActionSet(tuple(actions))
