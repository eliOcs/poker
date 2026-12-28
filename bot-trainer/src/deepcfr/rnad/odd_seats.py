"""Seats that play a distorted version of a policy, so that others learn to answer them.

In self-play every seat plays sensibly, so the policy rarely sees wild bets or calls, and nothing
corrects how it answers them. An odd seat leans towards some actions for a whole hand and looks
less at its cards, which reaches those spots with every kind of opponent.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch

from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.games.nlhe6max_state import FULL_RING_SEATS

from .engine import masked_log_softmax

CARDS = 52
_LEAST_LOG_P = -14.0


@dataclass(frozen=True, slots=True)
class OddSeats:
    """`seat` is each hand's odd seat, or -1; `heed` in [0, 1] is how much of the policy is left."""

    seat: np.ndarray
    heed: torch.Tensor
    leanings: torch.Tensor

    def decide(self, deciders: np.ndarray) -> np.ndarray:
        """Tell which decisions, numbered as in `NativeRNaDBatch.deciders`, odd seats make."""
        hand, seat = np.divmod(deciders, FULL_RING_SEATS)
        return self.seat[hand] == seat

    def distort(
        self,
        log_p: torch.Tensor,
        legal_mask: torch.Tensor,
        card_ids: torch.Tensor,
        deciders: np.ndarray,
    ) -> torch.Tensor:
        """Turn the policy's log-probs into those that each hand's odd seat acts with."""
        hand = torch.as_tensor(deciders // FULL_RING_SEATS)
        board_cards = (card_ids[:, 2:] < CARDS).sum(dim=1).cpu()
        street = (board_cards - 2).clamp(min=0)
        heed, leaning = self.heed[hand, None], self.leanings[hand, street]
        scores = heed.to(log_p) * log_p.clamp(min=_LEAST_LOG_P) + leaning.to(log_p)
        return masked_log_softmax(scores, legal_mask)


def sample_odd_seats(rng: np.random.Generator, stacks: np.ndarray, share: float) -> OddSeats:
    """Give one player an odd style in `share` of the hands."""
    hands = len(stacks)
    player = np.where(stacks > 0, rng.random(stacks.shape), -1.0).argmax(axis=1)
    size = rng.uniform(1.0, 4.0, (hands, 1, 1))
    on_every_street = rng.standard_normal((hands, 1, NUM_ACTIONS))
    by_street = rng.standard_normal((hands, 4, NUM_ACTIONS))
    return OddSeats(
        seat=np.where(rng.random(hands) < share, player, -1),
        heed=torch.as_tensor(rng.random(hands) ** 2, dtype=torch.float32),
        leanings=torch.as_tensor(size * (on_every_street + 0.7 * by_street), dtype=torch.float32),
    )
