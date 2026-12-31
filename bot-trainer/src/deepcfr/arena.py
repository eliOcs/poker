"""Head-to-head 6-max duplicate arena against any Pluton-protocol BotEngine."""

from __future__ import annotations

import contextlib
import json
import math
import subprocess
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np

from deepcfr.evaluator import EvalResult, sample_abstract_actions, sample_from_probs
from deepcfr.games.abstraction import (
    ACT_ALL_IN,
    ACT_CHECK_CALL,
    ACT_FOLD,
    ACT_RAISE_SMALL,
)
from deepcfr.games.cards import format_card
from deepcfr.games.nlhe6max import (
    abstract_action_to_concrete,
    apply_concrete_action,
    deal_hand,
    sample_random_hands,
    validate_concrete_action_for_state,
)
from deepcfr.games.nlhe6max_state import (
    BIG_BLIND,
    FULL_RING_SEATS,
    NUM_SEATS,
    VISIBLE_BOARD_CARDS,
    CallAction,
    CallRecord,
    ConcreteAction,
    FoldAction,
    FoldRecord,
    NLHEState,
    StackMode,
    TerminalPhase,
)
from deepcfr.policy import DeepCFRPolicy
from deepcfr.preflop_bench import PreflopBenchmarkReport, evaluate_acevedo_preflop
from deepcfr.scripted_opponents import (
    ArchetypeStyle,
    ScriptedAgent,
    opponent_slot_for_seat,
    opponent_styles_for,
)
from deepcfr.serve import (
    SEAT_INDEX_BY_INT,
    EngineRequestDict,
    ProtocolActionDict,
    decode_protocol_action,
)


@dataclass(frozen=True, slots=True)
class EngineChoice:
    action: ConcreteAction
    p: float


class ConcretePlayer(Protocol):
    def decide_concrete(self, state: NLHEState, rng: np.random.Generator) -> ConcreteAction: ...


def state_to_engine_request(state: NLHEState, req_id: int) -> EngineRequestDict:
    if len(state.initial_stacks) not in (NUM_SEATS, FULL_RING_SEATS):
        raise ValueError(
            f"Expected {NUM_SEATS} or {FULL_RING_SEATS} stacks for engine request, "
            f"got {len(state.initial_stacks)}"
        )
    hero = state.acting_seat
    vis = VISIBLE_BOARD_CARDS[state.street]
    actions: list[ProtocolActionDict] = []
    for rec in state.history:
        if isinstance(rec.action, FoldRecord):
            actions.append({"type": "fold"})
        elif isinstance(rec.action, CallRecord):
            actions.append({"type": "call"})
        else:
            actions.append({"type": "raise", "to": rec.action.to})
    request: EngineRequestDict = {
        "id": req_id,
        "button": SEAT_INDEX_BY_INT[state.button],
        "stacks": tuple(state.initial_stacks),
        "seat": SEAT_INDEX_BY_INT[hero],
        "hole": (format_card(state.hole[hero][0]), format_card(state.hole[hero][1])),
        "board": [format_card(c) for c in state.board[:vis]],
        "actions": actions,
    }
    if state.stakes is not None:
        prizes, others = state.stakes.prizes, state.stakes.others
        request["tournament"] = {
            "prizes": prizes[prizes > 0].tolist(),
            "others": others.astype(int).tolist(),
        }
    return request


_VALID_ENGINE_SOURCES = frozenset({"blueprint", "unseen", "capped", "search"})


def _validate_engine_choice(choice: object, state: NLHEState) -> EngineChoice:
    if not isinstance(choice, dict):
        raise RuntimeError(f"Invalid strategy choice: {choice!r}")
    p = choice.get("p")
    if isinstance(p, bool) or not isinstance(p, (int, float)) or not math.isfinite(p) or p < 0:
        raise RuntimeError(f"Invalid strategy probability: {choice!r}")
    try:
        action = decode_protocol_action(choice)
        validate_concrete_action_for_state(state, action)
    except ValueError as exc:
        raise RuntimeError(f"Invalid strategy choice {choice!r}: {exc}") from exc
    return EngineChoice(action=action, p=float(p))


def _validate_engine_response(
    resp: object,
    *,
    expected_id: int,
    state: NLHEState,
) -> list[EngineChoice]:
    if not isinstance(resp, dict):
        raise RuntimeError(f"Bot engine returned non-object JSON: {resp!r}")
    resp_id = resp.get("id")
    if isinstance(resp_id, bool) or not isinstance(resp_id, int) or resp_id != expected_id:
        raise RuntimeError(f"Bot engine response id {resp_id!r} != expected {expected_id}")
    if "error" in resp:
        raise RuntimeError(f"Bot engine error: {resp['error']}")
    source = resp.get("source")
    if source not in _VALID_ENGINE_SOURCES:
        raise RuntimeError(f"Bot engine returned invalid source: {source!r}")
    strategy = resp.get("strategy")
    if not isinstance(strategy, list) or not strategy:
        raise RuntimeError(f"Bot engine returned empty/invalid strategy: {resp!r}")

    validated = [_validate_engine_choice(choice, state) for choice in strategy]
    total_p = sum(choice.p for choice in validated)
    if not math.isfinite(total_p) or total_p <= 0.0:
        raise RuntimeError(f"Bot engine strategy has invalid total probability: {total_p}")
    return [EngineChoice(action=choice.action, p=choice.p / total_p) for choice in validated]


class SubprocessEnginePlayer:
    """Client for any Pluton-protocol BotEngine subprocess (`noregrets` or `deepcfr`)."""

    def __init__(self, command: str | Path, args: list[str]) -> None:
        self._proc = subprocess.Popen(
            [str(command), *args],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        self._next_id = 0
        self.decisions: Counter[tuple[int, str]] = Counter()  # by street and source
        assert (
            self._proc.stdout is not None
            and self._proc.stdin is not None
            and self._proc.stderr is not None
        )
        try:
            ready_line = self._proc.stdout.readline()
            if not ready_line:
                err = self._proc.stderr.read()
                raise RuntimeError(f"Bot engine exited before ready: {err}")
            msg = json.loads(ready_line)
            if not isinstance(msg, dict) or msg.get("ready") is not True:
                raise RuntimeError(f"Expected ready message, got: {msg}")
        except BaseException:
            self.close()
            raise

    def close(self) -> None:
        assert (
            self._proc.stdin is not None
            and self._proc.stdout is not None
            and self._proc.stderr is not None
        )
        if self._proc.poll() is None:
            with contextlib.suppress(BrokenPipeError):
                self._proc.stdin.close()
            try:
                self._proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self._proc.kill()
                self._proc.wait()
        for pipe in (self._proc.stdin, self._proc.stdout, self._proc.stderr):
            pipe.close()

    def __enter__(self) -> SubprocessEnginePlayer:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        assert self._proc.stdin is not None and self._proc.stdout is not None
        req_id = self._next_id
        self._next_id += 1
        req = state_to_engine_request(state, req_id)
        self._proc.stdin.write(json.dumps(req) + "\n")
        self._proc.stdin.flush()
        line = self._proc.stdout.readline()
        if not line:
            err = self._proc.stderr.read() if self._proc.stderr else ""
            raise RuntimeError(f"Bot engine closed stdout unexpectedly: {err}")
        resp = json.loads(line)
        strategy = _validate_engine_response(resp, expected_id=req_id, state=state)
        self.decisions[state.street, resp["source"]] += 1
        return strategy

    def decide_concrete(self, state: NLHEState, rng: np.random.Generator) -> ConcreteAction:
        strategy = self.query_strategy(state)
        probs = np.array([[c.p for c in strategy]], dtype=np.float64)
        idx = sample_from_probs(probs, rng)[0]
        return strategy[idx].action

    def predict_batch_for_preflop_bench(self, states: list[NLHEState]) -> np.ndarray:
        out = np.zeros((len(states), 8), dtype=np.float64)
        for i, st in enumerate(states):
            strat = self.query_strategy(st)
            s = st.acting_seat
            all_in_to = st.street_bets[s] + st.seat_stack(s)
            for c in strat:
                if isinstance(c.action, FoldAction):
                    out[i, ACT_FOLD] += c.p
                elif isinstance(c.action, CallAction):
                    out[i, ACT_CHECK_CALL] += c.p
                else:
                    if c.action.to >= all_in_to:
                        out[i, ACT_ALL_IN] += c.p
                    else:
                        out[i, ACT_RAISE_SMALL] += c.p
            out[i] /= float(out[i].sum())
        return out.astype(np.float32)


class PolicyConcretePlayer:
    def __init__(self, policy: DeepCFRPolicy) -> None:
        self.policy = policy

    def decide_concrete(self, state: NLHEState, rng: np.random.Generator) -> ConcreteAction:
        probs, legal = self.policy.predict_one(state)
        chosen = sample_abstract_actions(probs[None, :], rng)[0]
        return abstract_action_to_concrete(state, chosen, legal)


class ScriptedConcretePlayer:
    def __init__(self, style: ArchetypeStyle) -> None:
        self._agent = ScriptedAgent(style)

    def decide_concrete(self, state: NLHEState, rng: np.random.Generator) -> ConcreteAction:
        act = self._agent.act_one(state, rng)
        return abstract_action_to_concrete(state, act)


@dataclass
class HeadToHeadResult:
    focal_name: str
    field_name: str
    hands_played: int
    focal_mbb_per_hand: float
    ci95_mbb: float
    stack_mode: StackMode


def play_duplicate_match(
    focal: ConcretePlayer,
    field: ConcretePlayer | Sequence[ConcretePlayer],
    *,
    focal_name: str,
    field_name: str,
    num_deals: int = 100,
    stack_mode: StackMode = "fixed",
    seed: int = 123,
) -> HeadToHeadResult:
    rng = np.random.default_rng(seed)
    field_list: Sequence[ConcretePlayer] = (
        field if isinstance(field, Sequence) else [field] * (NUM_SEATS - 1)
    )
    base_deals = sample_random_hands(rng, num_deals, num_seats=NUM_SEATS, stack_mode=stack_mode)
    deal_net_bb = np.zeros((num_deals, NUM_SEATS), dtype=np.float64)

    for d_idx, base in enumerate(base_deals):
        for focal_seat in range(NUM_SEATS):
            st = deal_hand(
                button=base.button,
                stacks=base.initial_stacks,
                hole=base.hole,
                board=base.board,
                hand_ranks=base.hand_ranks,
            )
            steps = 0
            while not isinstance(st.phase, TerminalPhase):
                if st.acting_seat == focal_seat:
                    action = focal.decide_concrete(st, rng)
                else:
                    slot = opponent_slot_for_seat(st.acting_seat, focal_seat)
                    action = field_list[slot % len(field_list)].decide_concrete(st, rng)
                apply_concrete_action(st, action, in_place=True)
                steps += 1
                if steps > 120:
                    raise RuntimeError(
                        f"Hand exceeded 120 actions without reaching terminal state (deal={d_idx}, seat={focal_seat})"
                    )
            deal_net_bb[d_idx, focal_seat] = st.phase.payoffs[focal_seat] / float(BIG_BLIND)

    per_deal_bb = deal_net_bb.mean(axis=1)
    mean_mbb = float(per_deal_bb.mean() * 1000.0)
    std_mbb = float(per_deal_bb.std(ddof=1) * 1000.0) if num_deals > 1 else 0.0
    ci95 = 1.96 * std_mbb / math.sqrt(max(num_deals, 1))
    return HeadToHeadResult(
        focal_name=focal_name,
        field_name=field_name,
        hands_played=num_deals * NUM_SEATS,
        focal_mbb_per_hand=mean_mbb,
        ci95_mbb=ci95,
        stack_mode=stack_mode,
    )


def benchmark_external_engine(
    engine: SubprocessEnginePlayer,
    *,
    ranges_json_path: str | Path | None = None,
    deals: int = 100,
    stack_mode: StackMode = "fixed",
    seed: int = 123,
) -> tuple[list[EvalResult], PreflopBenchmarkReport | None]:
    evals: list[EvalResult] = []
    for opp in ("station", "tag_rec", "mixed"):
        field = [ScriptedConcretePlayer(style) for style in opponent_styles_for(opp)]
        res = play_duplicate_match(
            engine,
            field,
            focal_name="engine",
            field_name=opp,
            num_deals=deals,
            stack_mode=stack_mode,
            seed=seed,
        )
        evals.append(
            EvalResult(
                opponent_name=opp,
                hands_played=res.hands_played,
                mbb_per_hand=res.focal_mbb_per_hand,
                ci95_mbb=res.ci95_mbb,
                stack_mode=stack_mode,
            )
        )
    preflop = None
    if ranges_json_path is not None:
        preflop = evaluate_acevedo_preflop(engine.predict_batch_for_preflop_bench, ranges_json_path)
    return evals, preflop
