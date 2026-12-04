"""6-Max Variable-Stack Evaluation Harness: Recreational Archetypes & Multiway LBR.

Evaluates a trained Deep CFR bot using ACPC-style duplicate deals (hero rotated
through all 6 seats on every identical deal to sharply reduce variance) against:
  - random:   uniform legal actions
  - station:  passive calling station (classic recreational leak)
  - nit:      tight-passive recreational player
  - maniac:   loose-aggressive whale (over-raises & over-bluffs)
  - tag_rec:  ABC tight-aggressive recreational player (hand strength + draws + pot odds)
  - mixed:    realistic 6-max home-game table (1 station, 1 nit, 1 maniac, 2 tag_rec)
Plus a multiway greedy Local Best Response (LBR) exploitability lower-bound probe.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol, TypeVar

import numpy as np

from deepcfr.games.abstraction import (
    ABSTRACT_ACTION_IDS,
    ACT_CHECK_CALL,
    ACT_FOLD,
    NUM_ACTIONS,
    AbstractActionId,
    LegalActionSet,
)
from deepcfr.games.cards import evaluate_7cards_batch
from deepcfr.games.nlhe6max import apply_abstract_action, deal_hand, sample_random_hands
from deepcfr.games.nlhe6max_state import (
    BIG_BLIND,
    NUM_SEATS,
    VISIBLE_BOARD_CARDS,
    ActivePhase,
    FoldedSeat,
    NLHEState,
    StackMode,
    TerminalPhase,
)
from deepcfr.scripted_opponents import (
    OpponentPoolName,
    ScriptedAgent,
    opponent_slot_for_seat,
    opponent_styles_for,
)


class Agent(Protocol):
    def act_batch(
        self, states: list[NLHEState], rng: np.random.Generator
    ) -> list[AbstractActionId]: ...


def sample_from_probs(probs: np.ndarray, rng: np.random.Generator) -> list[int]:
    if probs.ndim != 2 or probs.shape[1] == 0:
        raise ValueError(f"Expected non-empty 2D probs array, got {probs.shape}")
    if not np.all(np.isfinite(probs)) or np.any(probs < 0.0):
        raise ValueError("invalid probability distribution: negative or non-finite values")
    row_sums = probs.sum(axis=1)
    if not np.all(np.isfinite(row_sums)) or np.any(row_sums <= 0.0):
        raise ValueError("invalid probability distribution: non-finite or non-positive row sum")
    n = probs.shape[0]
    u = rng.random(n) * row_sums
    cdf = np.cumsum(probs, axis=1)
    reached = cdf >= u[:, None]
    last_pos = probs.shape[1] - 1 - np.argmax((probs > 0.0)[:, ::-1], axis=1)
    actions = np.where(reached.any(axis=1), np.argmax(reached, axis=1), last_pos)
    return actions.tolist()


def sample_abstract_actions(probs: np.ndarray, rng: np.random.Generator) -> list[AbstractActionId]:
    if probs.ndim != 2 or probs.shape[1] != NUM_ACTIONS:
        raise ValueError(f"Expected probs shape (N, {NUM_ACTIONS}), got {probs.shape}")
    return [ABSTRACT_ACTION_IDS[i] for i in sample_from_probs(probs, rng)]


class BatchPolicy(Protocol):
    def predict_batch(self, states: list[NLHEState]) -> np.ndarray: ...


class NeuralAgent:
    """Wraps a DeepCFRPolicy for batched evaluation."""

    def __init__(self, policy: BatchPolicy) -> None:
        self.policy = policy

    def act_batch(
        self, states: list[NLHEState], rng: np.random.Generator
    ) -> list[AbstractActionId]:
        probs = self.policy.predict_batch(states)
        return sample_abstract_actions(probs, rng)


@dataclass
class EvalResult:
    opponent_name: str
    hands_played: int
    mbb_per_hand: float
    ci95_mbb: float
    stack_mode: StackMode


_ActT_co = TypeVar("_ActT_co", covariant=True)


class BatchActor(Protocol[_ActT_co]):
    def act_batch(
        self, states: list[NLHEState], rng: np.random.Generator
    ) -> Sequence[_ActT_co]: ...


_DuplicateGame = tuple[int, int, NLHEState]


def _initial_duplicate_games(base_deals: Sequence[NLHEState]) -> list[_DuplicateGame]:
    return [
        (
            d_idx,
            hero_seat,
            deal_hand(
                button=base.button,
                stacks=base.initial_stacks,
                hole=base.hole,
                board=base.board,
                hand_ranks=base.hand_ranks,
            ),
        )
        for d_idx, base in enumerate(base_deals)
        for hero_seat in range(NUM_SEATS)
    ]


@dataclass(frozen=True, slots=True)
class _DuplicateRound:
    finished: list[tuple[int, int, int]]
    active: list[_DuplicateGame]
    hero_turns: list[int]
    opp_turns: dict[int, list[int]]


def _sort_duplicate_round(games: list[_DuplicateGame], num_opponents: int) -> _DuplicateRound:
    rnd = _DuplicateRound(finished=[], active=[], hero_turns=[], opp_turns={})
    for item in games:
        d_idx, hero_seat, st = item
        match st.phase:
            case TerminalPhase(payoffs=payoffs):
                rnd.finished.append((d_idx, hero_seat, payoffs[hero_seat]))
            case ActivePhase(acting_seat=acting_seat) if acting_seat == hero_seat:
                rnd.hero_turns.append(len(rnd.active))
                rnd.active.append(item)
            case ActivePhase(acting_seat=acting_seat):
                opp_slot = opponent_slot_for_seat(acting_seat, hero_seat) % num_opponents
                rnd.opp_turns.setdefault(opp_slot, []).append(len(rnd.active))
                rnd.active.append(item)
    return rnd


def _choose_round_actions[ActT](
    rnd: _DuplicateRound,
    hero_agent: BatchActor[ActT],
    opp_pool: Sequence[BatchActor[ActT]],
    rng: np.random.Generator,
) -> list[ActT]:
    batches = [(hero_agent, rnd.hero_turns)] if rnd.hero_turns else []
    batches += [(opp_pool[slot], turns) for slot, turns in rnd.opp_turns.items()]
    chosen: list[ActT | None] = [None] * len(rnd.active)
    for agent, turns in batches:
        acts = agent.act_batch([rnd.active[pos][2] for pos in turns], rng)
        for pos, act in zip(turns, acts, strict=True):
            chosen[pos] = act

    actions: list[ActT] = []
    for pos, act in enumerate(chosen):
        if act is None:
            raise RuntimeError(f"missing action for active game slot {pos}")
        actions.append(act)
    return actions


def run_duplicate_6max_games[ActT](
    *,
    base_deals: Sequence[NLHEState],
    hero_agent: BatchActor[ActT],
    opp_pool: Sequence[BatchActor[ActT]],
    apply_action: Callable[[NLHEState, ActT], object],
    rng: np.random.Generator,
) -> np.ndarray:
    deal_net_bb = np.zeros((len(base_deals), NUM_SEATS), dtype=np.float64)
    active_games = _initial_duplicate_games(base_deals)
    while active_games:
        rnd = _sort_duplicate_round(active_games, len(opp_pool))
        for d_idx, hero_seat, payoff in rnd.finished:
            deal_net_bb[d_idx, hero_seat] = payoff / float(BIG_BLIND)
        if not rnd.active:
            break
        actions = _choose_round_actions(rnd, hero_agent, opp_pool, rng)
        for (_d, _h, st), act in zip(rnd.active, actions, strict=True):
            apply_action(st, act)
        active_games = rnd.active
    return deal_net_bb


def _run_duplicate_6max_eval(
    *,
    hero_agent: Agent,
    opp_pool: Sequence[Agent],
    opponent_name: str,
    num_deals: int,
    stack_mode: StackMode,
    rng: np.random.Generator,
) -> EvalResult:
    base_deals = sample_random_hands(rng, num_deals, num_seats=NUM_SEATS, stack_mode=stack_mode)
    deal_net_bb = run_duplicate_6max_games(
        base_deals=base_deals,
        hero_agent=hero_agent,
        opp_pool=opp_pool,
        apply_action=lambda st, act: apply_abstract_action(st, act, in_place=True),
        rng=rng,
    )
    per_deal_mean_bb = deal_net_bb.mean(axis=1)
    mean_mbb = float(per_deal_mean_bb.mean() * 1000.0)
    std_mbb = float(per_deal_mean_bb.std(ddof=1) * 1000.0) if num_deals > 1 else 0.0
    ci95 = 1.96 * std_mbb / math.sqrt(max(num_deals, 1))
    return EvalResult(
        opponent_name=opponent_name,
        hands_played=num_deals * NUM_SEATS,
        mbb_per_hand=mean_mbb,
        ci95_mbb=ci95,
        stack_mode=stack_mode,
    )


def evaluate_duplicate_6max(
    hero_agent: Agent,
    opponent_name: OpponentPoolName,
    *,
    num_deals: int = 200,
    stack_mode: StackMode = "variable",
    seed: int = 123,
) -> EvalResult:
    rng = np.random.default_rng(seed)
    opp_pool = [ScriptedAgent(style) for style in opponent_styles_for(opponent_name)]
    return _run_duplicate_6max_eval(
        hero_agent=hero_agent,
        opp_pool=opp_pool,
        opponent_name=opponent_name,
        num_deals=num_deals,
        stack_mode=stack_mode,
        rng=rng,
    )


def evaluate_agents_head_to_head(
    focal_agent: Agent,
    field_agent: Agent,
    *,
    opponent_name: str = "field",
    num_deals: int = 500,
    stack_mode: StackMode = "variable",
    seed: int = 123,
) -> EvalResult:
    rng = np.random.default_rng(seed)
    return _run_duplicate_6max_eval(
        hero_agent=focal_agent,
        opp_pool=[field_agent],
        opponent_name=opponent_name,
        num_deals=num_deals,
        stack_mode=stack_mode,
        rng=rng,
    )


@dataclass(frozen=True, slots=True)
class _GreedyLBRAgent:
    bot_policy: BatchPolicy
    rollouts: int

    def _mc_equity(
        self,
        st: NLHEState,
        seat: int,
        n_opps: int,
        rollout_rng: np.random.Generator,
    ) -> float:
        vis = VISIBLE_BOARD_CARDS[st.street]
        used = {st.hole[seat][0], st.hole[seat][1], *st.board[:vis]}
        deck = np.array([c for c in range(52) if c not in used], dtype=np.int32)
        need_board = 5 - vis
        need_total = need_board + 2 * n_opps
        hands = np.empty((self.rollouts, n_opps + 1, 7), dtype=np.int32)
        for k in range(self.rollouts):
            draw = rollout_rng.choice(deck, size=need_total, replace=False)
            full_b = np.concatenate([np.array(st.board[:vis], dtype=np.int32), draw[:need_board]])
            hands[k, 0, 0] = st.hole[seat][0]
            hands[k, 0, 1] = st.hole[seat][1]
            hands[k, 0, 2:7] = full_b
            for o in range(n_opps):
                hands[k, o + 1, 0] = draw[need_board + 2 * o]
                hands[k, o + 1, 1] = draw[need_board + 2 * o + 1]
                hands[k, o + 1, 2:7] = full_b
        scores = evaluate_7cards_batch(hands)
        hero_s = scores[:, 0:1]
        opp_max = scores[:, 1:].max(axis=1, keepdims=True)
        wins = (hero_s > opp_max).sum()
        ties = (hero_s == opp_max).sum()
        return float((wins + 0.5 * ties) / self.rollouts)

    def _raise_fold_probs(self, st: NLHEState, legal: LegalActionSet) -> list[float]:
        next_states = [
            apply_abstract_action(st, act.action_id, legal, in_place=False)
            for act in legal.raises()
        ]
        fold_probs = [0.0] * len(next_states)
        non_term = [ns for ns in next_states if not ns.is_terminal]
        if not non_term:
            return fold_probs
        resp_probs = self.bot_policy.predict_batch(non_term)
        if not np.all(np.isfinite(resp_probs)) or np.any((resp_probs < 0.0) | (resp_probs > 1.0)):
            raise ValueError("Policy returned invalid probabilities during LBR evaluation")
        ptr = 0
        for idx, ns in enumerate(next_states):
            if not ns.is_terminal:
                fold_probs[idx] = float(resp_probs[ptr, ACT_FOLD])
                ptr += 1
        return fold_probs

    def _greedy_action(self, st: NLHEState, rng: np.random.Generator) -> AbstractActionId:
        legal = st.legal_actions()
        mask = legal.mask()
        s = st.acting_seat
        n_opps = sum(
            1 for i in range(st.num_seats) if i != s and not isinstance(st.seats[i], FoldedSeat)
        )
        if n_opps < 1:
            raise ValueError("Active hand must have at least one live opponent")
        eq = self._mc_equity(st, s, n_opps, rng)
        bb = float(st.big_blind)
        pot_bb = st.pot / bb
        to_call_bb = max(0, st.current_bet - st.street_bets[s]) / bb

        best_act: AbstractActionId = ACT_FOLD if mask[ACT_FOLD] else ACT_CHECK_CALL
        best_ev_bb = 0.0 if mask[ACT_FOLD] else -1e9

        call_ev_bb = eq * (pot_bb + to_call_bb) - to_call_bb
        if call_ev_bb > best_ev_bb:
            best_ev_bb = call_ev_bb
            best_act = ACT_CHECK_CALL

        for act, fp_one in zip(legal.raises(), self._raise_fold_probs(st, legal), strict=True):
            bet_add_bb = max(0, act.raise_to - st.street_bets[s]) / bb
            all_fold_p = fp_one**n_opps
            cont_eq = max(0.0, eq - 0.12 * fp_one)
            ev_bb = all_fold_p * pot_bb + (1.0 - all_fold_p) * (
                cont_eq * (pot_bb + 2.0 * bet_add_bb) - bet_add_bb
            )
            if ev_bb > best_ev_bb:
                best_ev_bb = ev_bb
                best_act = act.action_id
        return best_act

    def act_batch(
        self, states: list[NLHEState], rng: np.random.Generator
    ) -> list[AbstractActionId]:
        return [self._greedy_action(st, rng) for st in states]


def evaluate_multiway_lbr_probe(
    bot_policy: BatchPolicy,
    *,
    num_deals: int = 100,
    rollouts: int = 32,
    stack_mode: StackMode = "variable",
    seed: int = 999,
) -> EvalResult:
    """Fast multiway greedy Local Best Response (LBR) exploitability lower-bound probe.

    The LBR agent queries the bot's actual fold probability against candidate raises
    and estimates showdown equity via Monte Carlo rollouts against random live hands,
    picking the highest-EV action (fold / check-call / best raise).
    Reports how much the LBR wins against 5 copies of the bot (lower = less exploitable).
    """
    rng = np.random.default_rng(seed)
    return _run_duplicate_6max_eval(
        hero_agent=_GreedyLBRAgent(bot_policy, rollouts),
        opp_pool=[NeuralAgent(bot_policy)],
        opponent_name="multiway_lbr",
        num_deals=num_deals,
        stack_mode=stack_mode,
        rng=rng,
    )
