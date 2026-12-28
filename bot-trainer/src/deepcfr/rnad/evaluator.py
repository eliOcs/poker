"""Duplicate-deal evaluation of RNaD ActionSequenceTransformer checkpoints for 2-9 players."""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from deepcfr.evaluator import sample_abstract_actions
from deepcfr.features import HandBoardCache
from deepcfr.games.abstraction import AbstractActionId, LegalActionSet
from deepcfr.games.nlhe6max import apply_abstract_action
from deepcfr.games.nlhe6max_state import FULL_RING_SEATS, NUM_SEATS, NLHEState
from deepcfr.games.tables import deal_tables, sample_tables
from deepcfr.policy import DeepCFRPolicy
from deepcfr.scripted_opponents import (
    OpponentPoolName,
    ScriptedAgent,
    opponent_slot_for_seat,
    opponent_styles_for,
)

from .engine import masked_log_softmax
from .nlhe_trainer import policy_net_from_checkpoint, read_rnad_checkpoint
from .transformer import ActionSequenceTransformer, collate_sequences, encode_action_sequences_batch

_CPU = torch.device("cpu")


@dataclass(frozen=True, slots=True)
class RNaDEvalResult:
    num_seats: int
    deals: int
    hands: int
    bb_per_100: float
    ci95_bb_per_100: float


@dataclass(frozen=True, slots=True)
class _SeatedGame:
    hero_seat: int
    state: NLHEState


_ChooseActions = Callable[[list[_SeatedGame], list[LegalActionSet]], list[AbstractActionId]]


def load_rnad_checkpoint(path: str | Path, device: torch.device) -> ActionSequenceTransformer:
    """Load a `train_rnad_nlhe` checkpoint for inference; raises ValueError if it is invalid."""
    payload, config = read_rnad_checkpoint(path)
    return policy_net_from_checkpoint(payload, config).to(device).eval()


@torch.no_grad()
def _sample_hero_actions(
    net: ActionSequenceTransformer,
    states: list[NLHEState],
    legals: list[LegalActionSet],
    rng: np.random.Generator,
    device: torch.device,
    hb_cache: HandBoardCache,
) -> list[AbstractActionId]:
    seqs = encode_action_sequences_batch(states, legals, hb_cache=hb_cache)
    mask = torch.as_tensor([lg.mask() for lg in legals], dtype=torch.bool, device=device)
    logits, _ = net(*collate_sequences(seqs, device))
    return sample_abstract_actions(torch.exp(masked_log_softmax(logits, mask)).cpu().numpy(), rng)


def _play_to_showdown(
    games: list[_SeatedGame],
    choose_hero_actions: _ChooseActions,
    choose_opponent_actions: _ChooseActions,
) -> None:
    while live := [g for g in games if not g.state.is_terminal]:
        hero_turns = [g for g in live if g.state.acting_seat == g.hero_seat]
        opponent_turns = [g for g in live if g.state.acting_seat != g.hero_seat]
        for choose_actions, turns in (
            (choose_opponent_actions, opponent_turns),
            (choose_hero_actions, hero_turns),
        ):
            if turns:
                legals = [g.state.legal_actions() for g in turns]
                actions = choose_actions(turns, legals)
                for game, action, legal in zip(turns, actions, legals, strict=True):
                    apply_abstract_action(game.state, action, legal, in_place=True)


def _score_duplicate_deals(
    net: ActionSequenceTransformer,
    choose_opponent_actions: _ChooseActions,
    rng: np.random.Generator,
    *,
    num_seats: int,
    deals: int,
    stack_range_bb: tuple[float, float],
    device: torch.device,
) -> RNaDEvalResult:
    if not 2 <= num_seats <= FULL_RING_SEATS:
        raise ValueError(f"num_seats must be in 2..{FULL_RING_SEATS}, got {num_seats}")
    if deals < 1:
        raise ValueError(f"deals must be at least 1, got {deals}")
    tables = sample_tables(
        rng, deals, players=(num_seats, num_seats), stack_range_bb=stack_range_bb
    )
    games = [
        _SeatedGame(hero_seat, base.clone())
        for base in deal_tables(rng, tables)
        for hero_seat in range(base.num_seats)
        if base.initial_stacks[hero_seat] > 0
    ]
    hb_cache: HandBoardCache = {}

    def choose_hero_actions(
        turns: list[_SeatedGame], legals: list[LegalActionSet]
    ) -> list[AbstractActionId]:
        return _sample_hero_actions(net, [g.state for g in turns], legals, rng, device, hb_cache)

    _play_to_showdown(games, choose_hero_actions, choose_opponent_actions)
    hero_bb = np.array([g.state.payoffs[g.hero_seat] / g.state.big_blind for g in games])
    deal_means = hero_bb.reshape(deals, num_seats).mean(axis=1)
    ci95 = 1.96 * float(deal_means.std(ddof=1)) / math.sqrt(deals) if deals > 1 else 0.0
    return RNaDEvalResult(
        num_seats=num_seats,
        deals=deals,
        hands=len(games),
        bb_per_100=float(deal_means.mean()) * 100.0,
        ci95_bb_per_100=ci95 * 100.0,
    )


def eval_rnad_vs_pool(
    net: ActionSequenceTransformer,
    *,
    num_seats: int = NUM_SEATS,
    opponent_pool: OpponentPoolName = "mixed",
    deals: int = 100,
    stack_range_bb: tuple[float, float] = (20.0, 200.0),
    seed: int = 42,
    device: torch.device = _CPU,
) -> RNaDEvalResult:
    """Score `net` against scripted opponents, playing every deal once from each seat."""
    rng = np.random.default_rng(seed)
    opponents = [ScriptedAgent(style) for style in opponent_styles_for(opponent_pool)]

    def choose_scripted_actions(
        turns: list[_SeatedGame], _legals: list[LegalActionSet]
    ) -> list[AbstractActionId]:
        slots = [
            opponent_slot_for_seat(g.state.acting_seat, g.hero_seat, g.state.num_seats)
            for g in turns
        ]
        return [
            opponents[slot % len(opponents)].act_one(g.state, rng)
            for slot, g in zip(slots, turns, strict=True)
        ]

    return _score_duplicate_deals(
        net,
        choose_scripted_actions,
        rng,
        num_seats=num_seats,
        deals=deals,
        stack_range_bb=stack_range_bb,
        device=device,
    )


def eval_rnad_vs_blueprint(
    net: ActionSequenceTransformer,
    blueprint: DeepCFRPolicy,
    *,
    num_seats: int = NUM_SEATS,
    deals: int = 100,
    stack_range_bb: tuple[float, float] = (20.0, 200.0),
    seed: int = 42,
    device: torch.device = _CPU,
) -> RNaDEvalResult:
    """Score `net` against a table of `blueprint` copies, playing every deal from each seat."""
    if num_seats > NUM_SEATS:
        raise ValueError(f"Deep CFR blueprints play num_seats 2..{NUM_SEATS}, got {num_seats}")
    rng = np.random.default_rng(seed)

    def choose_blueprint_actions(
        turns: list[_SeatedGame], legals: list[LegalActionSet]
    ) -> list[AbstractActionId]:
        probs = blueprint.predict_batch_with_legals([g.state for g in turns], legals)
        return sample_abstract_actions(probs, rng)

    return _score_duplicate_deals(
        net,
        choose_blueprint_actions,
        rng,
        num_seats=num_seats,
        deals=deals,
        stack_range_bb=stack_range_bb,
        device=device,
    )
