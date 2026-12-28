from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from .abstraction import LegalActionSet, Street, compute_legal_actions
from .cards import CardId
from .icm import PrizeStakes

NUM_SEATS = 6
FULL_RING_SEATS = 9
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
    stakes: PrizeStakes | None = None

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
            stakes=self.stakes,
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
