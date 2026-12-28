"""Tests for self-play in which one seat of some hands plays a distorted style."""

from dataclasses import replace

import numpy as np
import pytest
import torch

from deepcfr.games.abstraction import ACT_CHECK_CALL, NUM_ACTIONS
from deepcfr.rnad import ActionSequenceTransformer, NLHERNaDConfig, train_rnad_nlhe
from deepcfr.rnad.nlhe_trainer import collect_batch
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


@pytest.mark.parametrize("use_native", [False, True])
def test_training_learns_from_the_hands_of_everyone_but_the_odd_seat(use_native: bool) -> None:
    caller = ActionSequenceTransformer(d_model=32).eval()
    with torch.no_grad():
        caller.policy_head.bias[ACT_CHECK_CALL] = 60.0
    cfg = replace(CONFIG, use_native=use_native)
    regular, against_odd = (
        collect_batch(
            caller,
            caller,
            np.random.default_rng(2),
            replace(cfg, odd_seat_share=share),
            torch.device("cpu"),
        )
        for share in (0.0, 1.0)
    )
    # Everyone who can open limps acts in every hand, except on the button.
    assert np.bincount(regular.deciders // SEATS).max() == 3
    assert np.bincount(against_odd.deciders // SEATS).max() == 2
    can_call = against_odd.legal_mask[:, ACT_CHECK_CALL]
    assert (against_odd.actions[can_call] == ACT_CHECK_CALL).all()
    # A calling station faces raises only from the odd seat.
    assert abs(against_odd.rewards).max() > abs(regular.rewards).max()


def test_opponents_are_not_paid_for_how_far_an_odd_seat_strays() -> None:
    torch.manual_seed(3)
    net, anchor = (ActionSequenceTransformer(d_model=32).eval() for _ in range(2))
    torch.nn.init.normal_(net.policy_head.weight, std=0.1)
    heads_up = replace(CONFIG, min_players=2, max_players=2, odd_seat_share=1.0)
    batch = collect_batch(net, anchor, np.random.default_rng(4), heads_up, torch.device("cpu"))
    last_steps = batch.traj_lengths.cumsum() - 1
    # Their only opponent is odd, so nothing but the payoff rewards them.
    assert (np.delete(batch.rewards, last_steps) == 0.0).all()
    assert abs(batch.rewards[last_steps]).max() > 1.0


def test_the_share_of_odd_seats_must_be_a_share() -> None:
    with pytest.raises(ValueError, match=r"odd_seat_share must be in \[0, 1\], got 1.5"):
        train_rnad_nlhe(replace(CONFIG, odd_seat_share=1.5))
