"""Matches between two policies on duplicate deals, played by the native rollout engine."""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np
import torch

from deepcfr.games.nlhe6max_state import FULL_RING_SEATS
from deepcfr.games.tables import TableBatch
from deepcfr.native.rnad_rollout import play_native_tables
from deepcfr.networks import masked_softmax
from deepcfr.policy import DeepCFRPolicy

from .distill import reconstruct_nlhe_features
from .engine import masked_log_softmax
from .nlhe_trainer import forward_float32
from .transformer import ActionSequenceTransformer

# Maps card IDs, state features, action tokens, their padding and legal actions to probabilities.
PolicyFn = Callable[[list[torch.Tensor], torch.Tensor], torch.Tensor]


@dataclass(frozen=True, slots=True)
class RNaDEvalResult:
    deals: int
    hands: int
    bb_per_100: float
    ci95_bb_per_100: float


def score_duplicate_deals(hero_bb: np.ndarray, deal: np.ndarray) -> RNaDEvalResult:
    """Average the hero's gains over each deal's hands, then over deals."""
    deal_means = np.bincount(deal, hero_bb) / np.bincount(deal)
    deals = len(deal_means)
    ci95 = 1.96 * float(deal_means.std(ddof=1)) / math.sqrt(deals) if deals > 1 else 0.0
    return RNaDEvalResult(deals, len(hero_bb), 100.0 * float(deal_means.mean()), 100.0 * ci95)


def rnad_policy(net: ActionSequenceTransformer) -> PolicyFn:
    def probs(infosets: list[torch.Tensor], legal: torch.Tensor) -> torch.Tensor:
        logits, _ = forward_float32(net, infosets, legal.device)
        return masked_log_softmax(logits, legal).exp() * legal

    return probs


def blueprint_policy(blueprint: DeepCFRPolicy) -> PolicyFn:
    """Play a Deep CFR blueprint, which reads six seats and plays for chips."""

    def probs(infosets: list[torch.Tensor], legal: torch.Tensor) -> torch.Tensor:
        return masked_softmax(blueprint.model(reconstruct_nlhe_features(*infosets)), legal)

    return probs


@torch.no_grad()
def act_by_seat(
    hero: PolicyFn,
    field: PolicyFn,
    hero_seat: np.ndarray,
    rng: torch.Generator,
    *views: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Act for `hero` in its seat of each hand and for `field` in the others.

    `views` are what the native rollout shows; the log-probs of the actions are returned too.
    """
    *columns, deciders = views
    *infosets, legal = (torch.as_tensor(column, device=rng.device) for column in columns)
    hand, seat = np.divmod(deciders, FULL_RING_SEATS)
    is_hero = torch.as_tensor(hero_seat[hand] == seat, device=rng.device)
    probs = torch.zeros(legal.shape, device=rng.device)
    for policy, turns in ((hero, is_hero), (field, ~is_hero)):
        rows = turns.nonzero().squeeze(1)
        if len(rows):
            probs[rows] = policy([column[rows] for column in infosets], legal[rows]).float()
    actions = torch.multinomial(probs, 1, generator=rng)
    log_p = probs.gather(1, actions).log()
    return actions.squeeze(1).cpu().numpy(), log_p.squeeze(1).cpu().numpy()


def play_match(
    hero: PolicyFn, field: PolicyFn, tables: TableBatch, *, seed: int, device: torch.device
) -> RNaDEvalResult:
    """Score `hero` against copies of `field`, playing every table once from each player's seat."""
    table, hero_seat = np.nonzero(tables.stacks)
    rng = torch.Generator(device).manual_seed(seed)

    def choose_actions(*views: np.ndarray) -> np.ndarray:
        return act_by_seat(hero, field, hero_seat, rng, *views)[0]

    gains = play_native_tables(choose_actions, tables.take(table))
    return score_duplicate_deals(gains[np.arange(len(table)), hero_seat], table)
