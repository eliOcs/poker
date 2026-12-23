"""Duplicate-deal evaluation of RNaD ActionSequenceTransformer checkpoints for 2-6 players."""

from __future__ import annotations

import math
import pickle
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from deepcfr.evaluator import sample_abstract_actions
from deepcfr.games.abstraction import AbstractActionId, LegalActionSet
from deepcfr.games.nlhe6max import apply_abstract_action, sample_random_hands
from deepcfr.games.nlhe6max_state import NUM_SEATS, NLHEState, StackMode
from deepcfr.scripted_opponents import (
    OpponentPoolName,
    ScriptedAgent,
    opponent_slot_for_seat,
    opponent_styles_for,
)

from .engine import masked_log_softmax
from .nlhe_trainer import NLHERNaDConfig
from .transformer import ActionSequenceTransformer, collate_sequences, encode_action_sequence

_CPU = torch.device("cpu")


@dataclass(frozen=True, slots=True)
class RNaDEvalResult:
    num_seats: int
    opponent_pool: OpponentPoolName
    deals: int
    hands: int
    bb_per_100: float
    ci95_bb_per_100: float


@dataclass(frozen=True, slots=True)
class _SeatedGame:
    hero_seat: int
    state: NLHEState


def _read_checkpoint_payload(path: Path) -> object:
    try:
        with torch.serialization.safe_globals([NLHERNaDConfig]):
            return torch.load(path, map_location="cpu", weights_only=True)
    except (pickle.UnpicklingError, RuntimeError, EOFError) as exc:
        raise ValueError(f"{path} is not a readable RNaD checkpoint") from exc


def load_rnad_checkpoint(path: str | Path, device: torch.device) -> ActionSequenceTransformer:
    """Load a `train_rnad_nlhe` checkpoint for inference; raises ValueError if it is invalid."""
    payload = _read_checkpoint_payload(Path(path))
    if not isinstance(payload, dict):
        raise ValueError("RNaD checkpoint must be a mapping")
    config, state_dict = payload.get("config"), payload.get("state_dict")
    if not isinstance(config, NLHERNaDConfig):
        raise ValueError("RNaD checkpoint is missing its NLHERNaDConfig")
    if type(config.d_model) is not int or config.d_model <= 0:
        raise ValueError(f"RNaD checkpoint d_model must be positive, got {config.d_model!r}")
    if not isinstance(state_dict, dict) or not all(isinstance(k, str) for k in state_dict):
        raise ValueError("RNaD checkpoint is missing its state_dict")
    try:
        net = ActionSequenceTransformer(d_model=config.d_model)
        net.load_state_dict(state_dict)
    except (AssertionError, RuntimeError) as exc:
        raise ValueError("RNaD checkpoint weights do not match its architecture") from exc
    if not all(torch.isfinite(weight).all() for weight in net.state_dict().values()):
        raise ValueError("RNaD checkpoint contains non-finite weights")
    return net.to(device).eval()


@torch.no_grad()
def _sample_hero_actions(
    net: ActionSequenceTransformer,
    states: list[NLHEState],
    legals: list[LegalActionSet],
    rng: np.random.Generator,
    device: torch.device,
) -> list[AbstractActionId]:
    seqs = [encode_action_sequence(st, lg) for st, lg in zip(states, legals, strict=True)]
    mask = torch.as_tensor([lg.mask() for lg in legals], dtype=torch.bool, device=device)
    logits, _ = net(*collate_sequences(seqs, device))
    return sample_abstract_actions(torch.exp(masked_log_softmax(logits, mask)).cpu().numpy(), rng)


def _play_to_showdown(
    net: ActionSequenceTransformer,
    opponents: list[ScriptedAgent],
    games: list[_SeatedGame],
    rng: np.random.Generator,
    device: torch.device,
) -> None:
    while live := [g for g in games if not g.state.is_terminal]:
        hero_states: list[NLHEState] = []
        for game in live:
            st = game.state
            if st.acting_seat == game.hero_seat:
                hero_states.append(st)
                continue
            slot = opponent_slot_for_seat(st.acting_seat, game.hero_seat, st.num_seats)
            apply_abstract_action(st, opponents[slot].act_one(st, rng), in_place=True)
        if hero_states:
            legals = [st.legal_actions() for st in hero_states]
            actions = _sample_hero_actions(net, hero_states, legals, rng, device)
            for st, action, legal in zip(hero_states, actions, legals, strict=True):
                apply_abstract_action(st, action, legal, in_place=True)


def eval_rnad_vs_pool(
    net: ActionSequenceTransformer,
    *,
    num_seats: int = NUM_SEATS,
    opponent_pool: OpponentPoolName = "mixed",
    deals: int = 100,
    stack_mode: StackMode = "variable",
    seed: int = 42,
    device: torch.device = _CPU,
) -> RNaDEvalResult:
    """Score `net` against scripted opponents, playing every deal once from each seat."""
    if not 2 <= num_seats <= NUM_SEATS:
        raise ValueError(f"num_seats must be in 2..{NUM_SEATS}, got {num_seats}")
    if deals < 1:
        raise ValueError(f"deals must be at least 1, got {deals}")
    rng = np.random.default_rng(seed)
    games = [
        _SeatedGame(hero_seat, base.clone())
        for base in sample_random_hands(rng, deals, num_seats=num_seats, stack_mode=stack_mode)
        for hero_seat in range(num_seats)
    ]
    opponents = [ScriptedAgent(style) for style in opponent_styles_for(opponent_pool)]
    _play_to_showdown(net, opponents, games, rng, device)
    hero_bb = np.array([g.state.payoffs[g.hero_seat] / g.state.big_blind for g in games])
    deal_means = hero_bb.reshape(deals, num_seats).mean(axis=1)
    ci95 = 1.96 * float(deal_means.std(ddof=1)) / math.sqrt(deals) if deals > 1 else 0.0
    return RNaDEvalResult(
        num_seats=num_seats,
        opponent_pool=opponent_pool,
        deals=deals,
        hands=len(games),
        bb_per_100=float(deal_means.mean()) * 100.0,
        ci95_bb_per_100=ci95 * 100.0,
    )
