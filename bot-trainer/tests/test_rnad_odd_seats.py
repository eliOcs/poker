"""Tests for the distorted styles that show how a blueprint answers wild opponents."""

from dataclasses import replace

import numpy as np
import pytest
import torch

from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.rnad import NLHERNaDConfig, train_rnad_nlhe
from deepcfr.rnad.odd_seats import sample_odd_seats

SEATS = 9
CONFIG = NLHERNaDConfig(
    rounds=1, hands_per_round=200, min_players=3, max_players=3, d_model=32, eta=0.5
)


def test_an_odd_style_never_breaks_the_rules_and_lasts_the_whole_street() -> None:
    odd = sample_odd_seats(np.random.default_rng(1), np.full((50, SEATS), 100), share=1.0)
    everyone = np.arange(50 * SEATS)
    turns = everyone[odd.decide(everyone)]
    np.testing.assert_array_equal(turns // SEATS, np.arange(50))
    cards = torch.full((50, 7), 52)
    legal = torch.arange(NUM_ACTIONS).expand(50, -1) % 3 != 0
    policy = torch.where(legal, -2.0, -1e9)
    probs = odd.distort(policy, legal, cards, turns).exp()
    torch.testing.assert_close(probs.sum(dim=1), torch.ones(50))
    assert (probs[~legal] == 0.0).all()
    other_hole_cards = cards.clone()
    other_hole_cards[:, :2] = torch.tensor([3, 7])
    torch.testing.assert_close(probs, odd.distort(policy, legal, other_hole_cards, turns).exp())
    # Styles differ between hands, and between the streets of one hand.
    assert probs.std(dim=0).max() > 0.2
    flop = cards.clone()
    flop[:, 2:5] = 0
    assert (probs - odd.distort(policy, legal, flop, turns).exp()).abs().max() > 0.2


def test_the_share_of_odd_seats_must_be_a_share() -> None:
    with pytest.raises(ValueError, match=r"odd_seat_share must be in \[0, 1\], got 1.5"):
        train_rnad_nlhe(replace(CONFIG, odd_seat_share=1.5))
