"""Stateless JSON-lines inference server matching Pluton Poker's BotEngine protocol."""

from __future__ import annotations

import json
import math
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Literal, NotRequired, TextIO, TypedDict

import numpy as np

from deepcfr.games.abstraction import (
    LegalCheckCall,
    LegalFold,
)
from deepcfr.games.cards import CardId, parse_card
from deepcfr.games.icm import PrizeStakes
from deepcfr.games.nlhe6max import apply_concrete_action, deal_hand
from deepcfr.games.nlhe6max_state import (
    BIG_BLIND,
    CALL_ACTION,
    FOLD_ACTION,
    FULL_RING_SEATS,
    NUM_SEATS,
    SMALL_BLIND,
    VISIBLE_BOARD_CARDS,
    ConcreteAction,
    NLHEState,
    RaiseAction,
    TerminalPhase,
)
from deepcfr.policy import DeepCFRPolicy, load_policy


class FoldActionDict(TypedDict):
    type: Literal["fold"]


class CallActionDict(TypedDict):
    type: Literal["call"]


class RaiseActionDict(TypedDict):
    type: Literal["raise"]
    to: int


ProtocolActionDict = FoldActionDict | CallActionDict | RaiseActionDict


SeatIndex = Literal[0, 1, 2, 3, 4, 5, 6, 7, 8]
_SEAT_INDICES: tuple[SeatIndex, ...] = (0, 1, 2, 3, 4, 5, 6, 7, 8)
SEAT_INDEX_BY_INT: dict[int, SeatIndex] = {s: s for s in _SEAT_INDICES}
_TABLE_SIZES = (NUM_SEATS, FULL_RING_SEATS)


class TournamentDict(TypedDict):
    prizes: list[float]
    others: list[int]


class EngineRequestDict(TypedDict):
    id: int
    button: SeatIndex
    stacks: tuple[int, ...]
    seat: SeatIndex
    hole: tuple[str, str]
    board: list[str]
    actions: list[ProtocolActionDict]
    tournament: NotRequired[TournamentDict]


class FoldChoiceDict(TypedDict):
    type: Literal["fold"]
    p: float


class CallChoiceDict(TypedDict):
    type: Literal["call"]
    p: float


class RaiseChoiceDict(TypedDict):
    type: Literal["raise"]
    to: int
    p: float


StrategyChoiceDict = FoldChoiceDict | CallChoiceDict | RaiseChoiceDict


class DecisionResponseDict(TypedDict):
    id: int
    strategy: list[StrategyChoiceDict]
    source: Literal["blueprint"]


MAX_JS_SAFE_INT = (1 << 53) - 1
PROB_CUTOFF = 0.12


def _require_strict_int(value: object, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer, got {value!r}")
    if abs(value) > MAX_JS_SAFE_INT:
        raise ValueError(f"{name} exceeds JS safe integer range: {value}")
    return value


def decode_protocol_action(raw: Mapping[str, object]) -> ConcreteAction:
    atype = raw.get("type")
    if atype == "fold":
        return FOLD_ACTION
    if atype == "call":
        return CALL_ACTION
    if atype == "raise":
        to_amt = _require_strict_int(raw.get("to"), "raise.to")
        if to_amt <= 0:
            raise ValueError(f"raise.to must be positive, got {to_amt}")
        return RaiseAction(to=to_amt)
    raise ValueError(f"unknown action type: {atype!r}")


def _require_seat_index(value: object, name: str, num_seats: int) -> SeatIndex:
    idx = _require_strict_int(value, name)
    seat = SEAT_INDEX_BY_INT.get(idx)
    if seat is None or seat >= num_seats:
        raise ValueError(f"{name} out of range: {idx}")
    return seat


def _parse_prizes(raw: list[object]) -> list[float]:
    prizes = [float(x) for x in raw if isinstance(x, int | float) and not isinstance(x, bool)]
    second = prizes[1] if len(prizes) > 1 else 0.0
    if (
        len(prizes) < max(len(raw), 1)
        or not all(math.isfinite(prize) and prize > 0 for prize in prizes)
        or prizes != sorted(prizes, reverse=True)
        or prizes[0] == second
    ):
        raise ValueError("prizes must fall from first place down")
    return prizes


def _parse_stakes(req: Mapping[str, object], stacks: tuple[int, ...]) -> PrizeStakes | None:
    """Read what a tournament hand is played for, by the Node server's rules."""
    if "tournament" not in req:
        return None
    raw = req["tournament"]
    prizes, others = (
        (raw.get("prizes"), raw.get("others")) if isinstance(raw, Mapping) else (None, None)
    )
    if not isinstance(prizes, list) or not isinstance(others, list):
        raise ValueError("tournament must list prizes and others")
    other_stacks = [_require_strict_int(x, "other stack") for x in others]
    if any(x <= 0 for x in other_stacks):
        raise ValueError("other stacks must be positive")
    return PrizeStakes(
        np.array(_parse_prizes(prizes), dtype=np.float64),
        np.array(other_stacks, dtype=np.float64),
        np.array(stacks, dtype=np.float64),
    )


def _validate_request(
    req: object,
) -> tuple[
    int,
    SeatIndex,
    tuple[int, ...],
    SeatIndex,
    tuple[CardId, CardId],
    list[CardId],
    list[ConcreteAction],
    PrizeStakes | None,
]:
    if not isinstance(req, Mapping):
        raise ValueError("request must be a JSON object")
    req_id = _require_strict_int(req.get("id"), "id")

    raw_stacks = req.get("stacks")
    if not isinstance(raw_stacks, list) or len(raw_stacks) not in _TABLE_SIZES:
        raise ValueError(f"expected {NUM_SEATS} or {FULL_RING_SEATS} stacks")
    parsed_stacks = [_require_strict_int(x, "stack") for x in raw_stacks]
    if any(x < 0 for x in parsed_stacks):
        raise ValueError("stacks must be non-negative")
    stacks = tuple(parsed_stacks)

    button = _require_seat_index(req.get("button"), "button", len(stacks))
    hero_seat = _require_seat_index(req.get("seat"), "seat", len(stacks))

    raw_hole = req.get("hole")
    if (
        not isinstance(raw_hole, list)
        or len(raw_hole) != 2
        or not all(isinstance(c, str) for c in raw_hole)
    ):
        raise ValueError("hole must be a list of 2 card strings")
    hole_cards: tuple[CardId, CardId] = (parse_card(raw_hole[0]), parse_card(raw_hole[1]))

    raw_board = req.get("board")
    if not isinstance(raw_board, list) or not all(isinstance(c, str) for c in raw_board):
        raise ValueError("board must be a list of card strings")
    if len(raw_board) not in VISIBLE_BOARD_CARDS:
        raise ValueError(f"invalid board length: {len(raw_board)}")
    board_cards = [parse_card(c) for c in raw_board]

    visible = [*hole_cards, *board_cards]
    if len(set(visible)) != len(visible):
        raise ValueError("duplicate card in hole/board")

    raw_actions = req.get("actions")
    if not isinstance(raw_actions, list) or not all(isinstance(a, Mapping) for a in raw_actions):
        raise ValueError("actions must be a list of objects")
    actions = [decode_protocol_action(a) for a in raw_actions]

    stakes = _parse_stakes(req, stacks)
    return req_id, button, stacks, hero_seat, hole_cards, board_cards, actions, stakes


def reconstruct_state_from_request(req: object) -> tuple[int, NLHEState]:
    req_id, button, stacks, hero_seat, hole_cards, board_cards, actions, stakes = _validate_request(
        req
    )
    n = len(stacks)

    used = set(hole_cards) | set(board_cards)
    rem = [CardId(c) for c in range(52) if c not in used]
    ptr = 0
    holes: list[tuple[CardId, CardId]] = []
    for s in range(n):
        if s == hero_seat:
            holes.append(hole_cards)
        else:
            holes.append((rem[ptr], rem[ptr + 1]))
            ptr += 2

    padded_board = list(board_cards)
    while len(padded_board) < 5:
        padded_board.append(rem[ptr])
        ptr += 1

    state = deal_hand(
        button=button,
        stacks=list(stacks),
        hole=holes,
        board=(padded_board[0], padded_board[1], padded_board[2], padded_board[3], padded_board[4]),
        small_blind=SMALL_BLIND,
        big_blind=BIG_BLIND,
        hand_ranks=[0] * n,
    )
    state.stakes = stakes

    for action in actions:
        apply_concrete_action(state, action, in_place=True)

    if isinstance(state.phase, TerminalPhase):
        raise ValueError("replayed hand is terminal; no decision needed")
    if state.phase.acting_seat != hero_seat:
        raise ValueError(
            f"expected seat {hero_seat} to act, but engine has seat {state.phase.acting_seat}"
        )
    expected_board = VISIBLE_BOARD_CARDS[state.street]
    if len(board_cards) != expected_board:
        raise ValueError(
            f"board length {len(board_cards)} disagrees with replayed street {state.street} (expected {expected_board})"
        )
    return req_id, state


def decide_request(policy: DeepCFRPolicy, req: Mapping[str, object]) -> DecisionResponseDict:
    req_id, state = reconstruct_state_from_request(req)
    probs, legal = policy.predict_one(state)

    choices: list[StrategyChoiceDict] = []
    raise_by_to: dict[int, float] = {}
    for act in legal.actions:
        p = float(probs[act.action_id])
        if not math.isfinite(p) or p < 0.0:
            raise RuntimeError(
                f"policy produced invalid probability {p!r} for action {act.action_id}"
            )
        if p < PROB_CUTOFF:
            continue
        if isinstance(act, LegalFold):
            choices.append({"type": "fold", "p": p})
        elif isinstance(act, LegalCheckCall):
            choices.append({"type": "call", "p": p})
        else:
            raise_by_to[act.raise_to] = raise_by_to.get(act.raise_to, 0.0) + p
    for to_amt, p_val in sorted(raise_by_to.items()):
        choices.append({"type": "raise", "to": to_amt, "p": p_val})

    total_p = sum(c["p"] for c in choices)
    for c in choices:
        c["p"] = round(c["p"] / total_p, 6)

    return {
        "id": req_id,
        "strategy": choices,
        "source": "blueprint",
    }


def run_serve_loop(
    blueprint_path: str | Path,
    *,
    device: str = "cpu",
    stdin: TextIO = sys.stdin,
    stdout: TextIO = sys.stdout,
    stderr: TextIO = sys.stderr,
) -> None:
    policy, meta = load_policy(blueprint_path, device=device, mode="strategy")
    iteration = meta.iteration
    print(
        f"deepcfr serve loaded {blueprint_path} (iter={iteration}, device={device})",
        file=stderr,
        flush=True,
    )
    stdout.write(json.dumps({"ready": True, "infosets": iteration}) + "\n")
    stdout.flush()

    for raw_line in stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id: int | None = None
        try:
            req = json.loads(line)
            if isinstance(req, dict):
                raw_id = req.get("id")
                if (
                    isinstance(raw_id, int)
                    and not isinstance(raw_id, bool)
                    and abs(raw_id) <= MAX_JS_SAFE_INT
                ):
                    req_id = raw_id
            resp = decide_request(policy, req)
        # JSON-lines RPC boundary: surface any request error in the protocol response.
        except Exception as exc:  # noqa: BLE001
            resp = {"id": req_id, "error": str(exc)}
        stdout.write(json.dumps(resp, allow_nan=False) + "\n")
        stdout.flush()
