"""Exact 6-max Variable-Stack No-Limit Texas Hold'em state machine."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import numpy as np

from .abstraction import (
    ACT_CHECK_CALL,
    ACT_FOLD,
    AbstractActionId,
    LegalActionSet,
    Street,
    can_seat_fold,
    can_seat_raise,
    compute_legal_actions,
    min_raise_to_amount,
)
from .cards import CardId, evaluate_7cards_batch

NUM_SEATS = 6
SMALL_BLIND = 50
BIG_BLIND = 100
VISIBLE_BOARD_CARDS: tuple[int, int, int, int] = (0, 3, 4, 5)

StackMode = Literal["fixed", "variable"]


@dataclass(frozen=True, slots=True)
class ActiveSeat:
    stack: int

    def __post_init__(self) -> None:
        if self.stack <= 0:
            raise ValueError(f"ActiveSeat requires positive stack, got {self.stack}")


@dataclass(frozen=True, slots=True)
class AllInSeat:
    pass


@dataclass(frozen=True, slots=True)
class FoldedSeat:
    stack: int

    def __post_init__(self) -> None:
        if self.stack < 0:
            raise ValueError(f"FoldedSeat requires non-negative stack, got {self.stack}")


SeatState = ActiveSeat | AllInSeat | FoldedSeat
ALL_IN_SEAT = AllInSeat()


@dataclass(frozen=True, slots=True)
class FoldAction:
    pass


@dataclass(frozen=True, slots=True)
class CallAction:
    pass


@dataclass(frozen=True, slots=True)
class RaiseAction:
    to: int


@dataclass(frozen=True, slots=True)
class FoldRecord:
    pass


@dataclass(frozen=True, slots=True)
class CallRecord:
    amount_bb: float
    pot_ratio: float


@dataclass(frozen=True, slots=True)
class RaiseRecord:
    to: int
    is_all_in: bool
    amount_bb: float
    pot_ratio: float


ConcreteAction = FoldAction | CallAction | RaiseAction
RecordedAction = FoldRecord | CallRecord | RaiseRecord
FOLD_ACTION = FoldAction()
CALL_ACTION = CallAction()
FOLD_RECORD = FoldRecord()


@dataclass(frozen=True, slots=True)
class ActivePhase:
    acting_seat: int


@dataclass(frozen=True, slots=True)
class TerminalPhase:
    payoffs: list[int]


HandPhase = ActivePhase | TerminalPhase


@dataclass(frozen=True, slots=True)
class NoAggressor:
    pass


@dataclass(frozen=True, slots=True)
class PostflopOnlyAggressor:
    last: int


@dataclass(frozen=True, slots=True)
class WithPreflopAggressor:
    preflop: int
    last: int


AggressorState = NoAggressor | PostflopOnlyAggressor | WithPreflopAggressor
NO_AGGRESSOR = NoAggressor()


@dataclass(slots=True)
class ActionRecord:
    seat: int
    street: Street
    action: RecordedAction
    stack_after_bb: float


@dataclass(slots=True)
class NLHEState:
    num_seats: int
    button: int
    small_blind: int
    big_blind: int
    initial_stacks: list[int]
    seats: list[SeatState]
    street_bets: list[int]
    total_bets: list[int]
    has_acted: list[bool]
    acted_at_bet: list[int]
    hole: list[tuple[CardId, CardId]]
    board: tuple[CardId, CardId, CardId, CardId, CardId]
    hand_ranks: list[int]
    street: Street
    pot: int
    current_bet: int
    last_raise_size: int
    raises_this_street: int
    phase: HandPhase
    history: list[ActionRecord]
    sb_seat: int
    aggressors: AggressorState = NO_AGGRESSOR
    has_preflop_call: bool = False

    @property
    def is_terminal(self) -> bool:
        return isinstance(self.phase, TerminalPhase)

    @property
    def acting_seat(self) -> int:
        if not isinstance(self.phase, ActivePhase):
            raise ValueError("acting_seat accessed on terminal hand")
        return self.phase.acting_seat

    @property
    def payoffs(self) -> list[int]:
        if not isinstance(self.phase, TerminalPhase):
            raise ValueError("payoffs accessed on active hand")
        return self.phase.payoffs

    def seat_stack(self, seat: int) -> int:
        s = self.seats[seat]
        return 0 if isinstance(s, AllInSeat) else s.stack

    def clone(self) -> NLHEState:
        cloned_phase: HandPhase = (
            TerminalPhase(payoffs=self.phase.payoffs.copy())
            if isinstance(self.phase, TerminalPhase)
            else self.phase
        )
        return NLHEState(
            num_seats=self.num_seats,
            button=self.button,
            small_blind=self.small_blind,
            big_blind=self.big_blind,
            initial_stacks=self.initial_stacks,
            seats=self.seats.copy(),
            street_bets=self.street_bets.copy(),
            total_bets=self.total_bets.copy(),
            has_acted=self.has_acted.copy(),
            acted_at_bet=self.acted_at_bet.copy(),
            hole=self.hole,
            board=self.board,
            hand_ranks=self.hand_ranks,
            street=self.street,
            pot=self.pot,
            current_bet=self.current_bet,
            last_raise_size=self.last_raise_size,
            raises_this_street=self.raises_this_street,
            phase=cloned_phase,
            history=self.history.copy(),
            sb_seat=self.sb_seat,
            aggressors=self.aggressors,
            has_preflop_call=self.has_preflop_call,
        )

    def can_reopen(self, seat: int) -> bool:
        if not self.has_acted[seat]:
            return True
        return (self.current_bet - self.acted_at_bet[seat]) >= self.big_blind and (
            self.current_bet > self.acted_at_bet[seat]
        )

    def legal_actions(self) -> LegalActionSet:
        if not isinstance(self.phase, ActivePhase):
            return LegalActionSet(())
        s = self.phase.acting_seat
        return compute_legal_actions(
            street=self.street,
            pot=self.pot,
            current_bet=self.current_bet,
            last_raise_size=self.last_raise_size,
            seat_bet=self.street_bets[s],
            seat_stack=self.seat_stack(s),
            big_blind=self.big_blind,
            raises_this_street=self.raises_this_street,
            can_reopen=self.can_reopen(s),
            allow_open_limp=self.has_preflop_call or (s == self.sb_seat),
        )


def _require_active(seats: list[SeatState], seat: int) -> ActiveSeat:
    st = seats[seat]
    if not isinstance(st, ActiveSeat):
        raise RuntimeError(f"Expected active seat at index {seat}, got {st!r}")
    return st


def _deduct_chips(seat: ActiveSeat, paid: int) -> ActiveSeat | AllInSeat:
    rem = seat.stack - paid
    if rem < 0:
        raise ValueError(f"Cannot deduct {paid} chips from stack {seat.stack}")
    return ALL_IN_SEAT if rem == 0 else ActiveSeat(stack=rem)


def validate_stack_mode(stack_mode: str) -> StackMode:
    if stack_mode == "fixed":
        return "fixed"
    if stack_mode == "variable":
        return "variable"
    raise ValueError(f"Unknown stack_mode: {stack_mode!r}; expected 'fixed' or 'variable'")


def _active_seat_indices(stacks: list[int]) -> list[int]:
    return [i for i, st in enumerate(stacks) if st > 0]


def _next_clockwise_in(start: int, candidates: set[int], n: int) -> int:
    for offset in range(1, n + 1):
        s = (start + offset) % n
        if s in candidates:
            return s
    raise RuntimeError("No active candidate seat found clockwise")


def deal_hand(
    *,
    button: int,
    stacks: list[int],
    hole: list[tuple[CardId, CardId]],
    board: tuple[CardId, CardId, CardId, CardId, CardId],
    small_blind: int = SMALL_BLIND,
    big_blind: int = BIG_BLIND,
    hand_ranks: list[int] | None = None,
) -> NLHEState:
    n = len(stacks)
    if any(st < 0 for st in stacks):
        raise ValueError(f"Starting stacks must be non-negative, got {list(stacks)}")
    if len(hole) != n:
        raise ValueError(f"Expected {n} hole pairs, got {len(hole)}")
    active = _active_seat_indices(stacks)
    if len(active) < 2:
        raise ValueError("Need at least 2 players with chips")
    active_set = set(active)

    if hand_ranks is None:
        arr = np.empty((n, 7), dtype=np.int32)
        for i in range(n):
            arr[i, 0] = hole[i][0]
            arr[i, 1] = hole[i][1]
            arr[i, 2:7] = board
        ranks_list = evaluate_7cards_batch(arr).tolist()
    else:
        ranks_list = hand_ranks

    seats: list[SeatState] = [FoldedSeat(stack=0) if st == 0 else ActiveSeat(stack=st) for st in stacks]
    street_bets = [0] * n
    total_bets = [0] * n
    has_acted = [False] * n
    acted_at_bet = [0] * n

    if len(active) == 2:
        sb_seat = button if button in active_set else active[0]
        bb_seat = _next_clockwise_in(sb_seat, active_set, n)
    else:
        sb_seat = _next_clockwise_in(button, active_set, n)
        bb_seat = _next_clockwise_in(sb_seat, active_set, n)

    sb_active = _require_active(seats, sb_seat)
    sb_amt = min(small_blind, sb_active.stack)
    seats[sb_seat] = _deduct_chips(sb_active, sb_amt)
    street_bets[sb_seat] = sb_amt
    total_bets[sb_seat] = sb_amt

    bb_active = _require_active(seats, bb_seat)
    bb_amt = min(big_blind, bb_active.stack)
    seats[bb_seat] = _deduct_chips(bb_active, bb_amt)
    street_bets[bb_seat] = bb_amt
    total_bets[bb_seat] = bb_amt

    pot = sb_amt + bb_amt
    current_bet = big_blind

    first_actor = -1
    for offset in range(1, n + 1):
        s = (bb_seat + offset) % n
        if isinstance(seats[s], ActiveSeat):
            first_actor = s
            break
    can_act_count = sum(1 for seat in seats if isinstance(seat, ActiveSeat))
    all_matched = all(
        street_bets[i] == current_bet for i in range(n) if isinstance(seats[i], ActiveSeat)
    )
    phase: HandPhase
    if first_actor < 0 or (can_act_count <= 1 and all_matched):
        phase = TerminalPhase(
            payoffs=_resolve_showdown_payoffs(
                num_seats=n,
                button=button,
                seats=seats,
                total_bets=total_bets,
                hand_ranks=ranks_list,
            )
        )
    else:
        phase = ActivePhase(acting_seat=first_actor)

    return NLHEState(
        num_seats=n,
        button=button,
        small_blind=small_blind,
        big_blind=big_blind,
        initial_stacks=list(stacks),
        seats=seats,
        street_bets=street_bets,
        total_bets=total_bets,
        has_acted=has_acted,
        acted_at_bet=acted_at_bet,
        hole=list(hole),
        board=board,
        hand_ranks=ranks_list,
        street=0,
        pot=pot,
        current_bet=current_bet,
        last_raise_size=big_blind,
        raises_this_street=0,
        phase=phase,
        history=[],
        sb_seat=sb_seat,
        has_preflop_call=False,
    )


def sample_random_hands(
    rng: np.random.Generator,
    count: int,
    *,
    num_seats: int = NUM_SEATS,
    stack_mode: StackMode = "variable",
    fixed_stack_bb: float = 100.0,
    min_stack_bb: float = 20.0,
    max_stack_bb: float = 200.0,
) -> list[NLHEState]:
    if not (np.isfinite(fixed_stack_bb) and fixed_stack_bb > 0.0):
        raise ValueError(f"fixed_stack_bb must be finite and positive, got {fixed_stack_bb}")
    if not (
        np.isfinite(min_stack_bb)
        and np.isfinite(max_stack_bb)
        and 2.0 <= min_stack_bb <= max_stack_bb
    ):
        raise ValueError(f"Expected 2.0 <= min_stack_bb <= max_stack_bb, got {min_stack_bb}..{max_stack_bb}")
    min_chips = int(np.ceil(min_stack_bb * BIG_BLIND))
    max_chips = int(np.floor(max_stack_bb * BIG_BLIND))
    if min_chips > max_chips:
        raise ValueError(f"Stack range {min_stack_bb}..{max_stack_bb} bb contains no whole chip amount")

    def _snap_chip(depth_bb: float) -> int:
        raw = int(round(depth_bb * BIG_BLIND / 50.0) * 50)
        if min_chips <= raw <= max_chips:
            return raw
        return max(min_chips, min(max_chips, int(round(depth_bb * BIG_BLIND))))
    cards_needed = num_seats * 2 + 5
    decks = np.empty((count, cards_needed), dtype=np.int32)
    for i in range(count):
        decks[i] = rng.choice(52, size=cards_needed, replace=False)

    holes_arr = decks[:, : num_seats * 2].reshape(count, num_seats, 2)
    boards_arr = decks[:, num_seats * 2 :]

    eval_in = np.empty((count, num_seats, 7), dtype=np.int32)
    eval_in[:, :, 0:2] = holes_arr
    eval_in[:, :, 2:7] = boards_arr[:, None, :]
    ranks_all = evaluate_7cards_batch(eval_in)

    buttons = rng.integers(0, num_seats, size=count)
    states: list[NLHEState] = []

    for i in range(count):
        if stack_mode == "fixed":
            st = [int(round(fixed_stack_bb * BIG_BLIND))] * num_seats
        else:
            r = float(rng.random())
            if min_stack_bb <= 100.0 <= max_stack_bb and r < 0.30:
                st = [int(round(100.0 * BIG_BLIND))] * num_seats
            elif r < 0.50:
                depth_bb = float(np.exp(rng.uniform(np.log(min_stack_bb), np.log(max_stack_bb))))
                st = [_snap_chip(depth_bb)] * num_seats
            else:
                depths = np.exp(rng.uniform(np.log(min_stack_bb), np.log(max_stack_bb), size=num_seats))
                st = [_snap_chip(float(d)) for d in depths]

        hole_list = [
            (CardId(int(holes_arr[i, s, 0])), CardId(int(holes_arr[i, s, 1])))
            for s in range(num_seats)
        ]
        board_t = (
            CardId(int(boards_arr[i, 0])),
            CardId(int(boards_arr[i, 1])),
            CardId(int(boards_arr[i, 2])),
            CardId(int(boards_arr[i, 3])),
            CardId(int(boards_arr[i, 4])),
        )
        states.append(
            deal_hand(
                button=int(buttons[i]),
                stacks=st,
                hole=hole_list,
                board=board_t,
                hand_ranks=ranks_all[i].tolist(),
            )
        )
    return states


def _count_live(state: NLHEState) -> int:
    return sum(1 for seat in state.seats if not isinstance(seat, FoldedSeat))


def _count_can_act(state: NLHEState) -> int:
    return sum(1 for seat in state.seats if isinstance(seat, ActiveSeat))


def _all_matched(state: NLHEState) -> bool:
    for i in range(state.num_seats):
        if not isinstance(state.seats[i], ActiveSeat):
            continue
        if state.street_bets[i] != state.current_bet:
            return False
    return True


def _find_next_actor(state: NLHEState, after_seat: int) -> int:
    n = state.num_seats
    for offset in range(1, n + 1):
        s = (after_seat + offset) % n
        if not isinstance(state.seats[s], ActiveSeat):
            continue
        if not state.has_acted[s] or state.street_bets[s] < state.current_bet:
            return s
    return -1


def _resolve_showdown_payoffs(
    *,
    num_seats: int,
    button: int,
    seats: list[SeatState],
    total_bets: list[int],
    hand_ranks: list[int],
) -> list[int]:
    live = [i for i in range(num_seats) if not isinstance(seats[i], FoldedSeat)]
    winnings = [0] * num_seats

    if len(live) == 1:
        winnings[live[0]] = sum(total_bets)
        return [winnings[i] - total_bets[i] for i in range(num_seats)]

    levels = sorted({b for b in total_bets if b > 0})
    prev_level = 0
    for lvl in levels:
        layer_chips = sum(max(0, min(b, lvl) - prev_level) for b in total_bets)
        eligible = [i for i in live if total_bets[i] >= lvl]
        if layer_chips > 0:
            if not eligible:
                raise RuntimeError(f"positive side-pot layer ({layer_chips}) has no eligible live player")
            best_rank = max(hand_ranks[i] for i in eligible)
            winners = [i for i in eligible if hand_ranks[i] == best_rank]
            share, rem = divmod(layer_chips, len(winners))
            for w in winners:
                winnings[w] += share
            if rem > 0:
                for offset in range(1, num_seats + 1):
                    s = (button + offset) % num_seats
                    if s in winners:
                        winnings[s] += 1
                        rem -= 1
                        if rem == 0:
                            break
        prev_level = lvl

    return [winnings[i] - total_bets[i] for i in range(num_seats)]


def _finish_hand(state: NLHEState) -> None:
    state.phase = TerminalPhase(
        payoffs=_resolve_showdown_payoffs(
            num_seats=state.num_seats,
            button=state.button,
            seats=state.seats,
            total_bets=state.total_bets,
            hand_ranks=state.hand_ranks,
        )
    )


_NEXT_STREET: dict[Street, Street] = {0: 1, 1: 2, 2: 3}


def _advance_street(state: NLHEState) -> None:
    if state.street == 3 or _count_live(state) <= 1:
        _finish_hand(state)
        return
    state.street = _NEXT_STREET[state.street]
    state.street_bets = [0] * state.num_seats
    state.has_acted = [False] * state.num_seats
    state.acted_at_bet = [0] * state.num_seats
    state.current_bet = 0
    state.last_raise_size = state.big_blind
    state.raises_this_street = 0

    if _count_can_act(state) <= 1:
        _finish_hand(state)
        return

    nxt = _find_next_actor(state, state.button)
    if nxt < 0:
        raise RuntimeError("No acting seat found after advancing street with active players")
    state.phase = ActivePhase(acting_seat=nxt)


def validate_concrete_action_for_state(state: NLHEState, action: ConcreteAction) -> None:
    if not isinstance(state.phase, ActivePhase):
        raise ValueError("Cannot apply action to a terminal hand")
    actor = state.phase.acting_seat
    actor_stack = _require_active(state.seats, actor).stack
    if isinstance(action, RaiseAction):
        all_in_to = state.street_bets[actor] + actor_stack
        min_to = min_raise_to_amount(state.current_bet, state.last_raise_size, state.big_blind)
        if not can_seat_raise(
            state.can_reopen(actor), actor_stack, state.current_bet, state.street_bets[actor]
        ):
            raise ValueError(f"seat {actor} cannot raise")
        if action.to > all_in_to or (action.to < min_to and action.to != all_in_to):
            raise ValueError(
                f"illegal raise to {action.to} for seat {actor} (min={min_to}, all_in={all_in_to})"
            )
    elif isinstance(action, FoldAction) and not can_seat_fold(state.current_bet, state.street_bets[actor]):
        raise ValueError(f"seat {actor} cannot fold when facing no bet")


def _record_raise_aggressor(aggressors: AggressorState, street: Street, seat: int) -> AggressorState:
    if street == 0:
        return WithPreflopAggressor(preflop=seat, last=seat)
    if isinstance(aggressors, WithPreflopAggressor):
        return WithPreflopAggressor(preflop=aggressors.preflop, last=seat)
    return PostflopOnlyAggressor(last=seat)


def apply_concrete_action(
    state: NLHEState,
    action: ConcreteAction,
    *,
    in_place: bool = False,
) -> NLHEState:
    validate_concrete_action_for_state(state, action)
    st = state if in_place else state.clone()
    s = st.acting_seat
    active_seat = _require_active(st.seats, s)
    pot_before = st.pot
    bb = float(st.big_blind)

    if isinstance(action, FoldAction):
        st.seats[s] = FoldedSeat(stack=active_seat.stack)
        st.has_acted[s] = True
        st.acted_at_bet[s] = st.current_bet
        st.history.append(
            ActionRecord(
                seat=s,
                street=st.street,
                action=FOLD_RECORD,
                stack_after_bb=st.seat_stack(s) / bb,
            )
        )
    elif isinstance(action, CallAction):
        to_call = max(0, st.current_bet - st.street_bets[s])
        paid = min(to_call, active_seat.stack)
        st.seats[s] = _deduct_chips(active_seat, paid)
        st.street_bets[s] += paid
        st.total_bets[s] += paid
        st.pot += paid
        if st.street == 0:
            st.has_preflop_call = True
        st.has_acted[s] = True
        st.acted_at_bet[s] = st.current_bet
        st.history.append(
            ActionRecord(
                seat=s,
                street=st.street,
                action=CallRecord(
                    amount_bb=paid / bb,
                    pot_ratio=paid / max(pot_before, st.big_blind),
                ),
                stack_after_bb=st.seat_stack(s) / bb,
            )
        )
    elif isinstance(action, RaiseAction):
        actual_to = action.to
        paid = actual_to - st.street_bets[s]
        prev_current = st.current_bet
        st.seats[s] = _deduct_chips(active_seat, paid)
        st.street_bets[s] = actual_to
        st.total_bets[s] += paid
        st.pot += paid
        is_shove = isinstance(st.seats[s], AllInSeat)
        if actual_to > prev_current:
            inc = actual_to - prev_current
            if inc >= st.last_raise_size:
                st.last_raise_size = inc
            st.current_bet = actual_to
            st.raises_this_street += 1
            st.aggressors = _record_raise_aggressor(st.aggressors, st.street, s)
        st.has_acted[s] = True
        st.acted_at_bet[s] = st.current_bet
        st.history.append(
            ActionRecord(
                seat=s,
                street=st.street,
                action=RaiseRecord(
                    to=actual_to,
                    is_all_in=is_shove,
                    amount_bb=paid / bb,
                    pot_ratio=paid / max(pot_before, st.big_blind),
                ),
                stack_after_bb=st.seat_stack(s) / bb,
            )
        )
    else:
        raise ValueError(f"Unknown concrete action: {action!r}")

    if _count_live(st) <= 1:
        _finish_hand(st)
        return st

    nxt = _find_next_actor(st, s)
    if nxt < 0:
        _advance_street(st)
    else:
        st.phase = ActivePhase(acting_seat=nxt)
    return st


def abstract_action_to_concrete(
    state: NLHEState,
    action_idx: AbstractActionId,
    legal: LegalActionSet | None = None,
) -> ConcreteAction:
    if action_idx == ACT_FOLD:
        return FOLD_ACTION
    if action_idx == ACT_CHECK_CALL:
        return CALL_ACTION
    legal_set = state.legal_actions() if legal is None else legal
    return RaiseAction(to=legal_set.raise_to_for(action_idx))


def apply_abstract_action(
    state: NLHEState,
    action_idx: AbstractActionId,
    legal: LegalActionSet | None = None,
    *,
    in_place: bool = False,
) -> NLHEState:
    concrete = abstract_action_to_concrete(state, action_idx, legal)
    return apply_concrete_action(state, concrete, in_place=in_place)
