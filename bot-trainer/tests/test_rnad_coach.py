"""Tests for training that copies a blueprint at some tables and self-plays the others."""

from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import ACT_CHECK_CALL, NUM_ACTIONS
from deepcfr.games.nlhe6max import apply_abstract_action
from deepcfr.games.tables import TableBatch, deal_tables, sample_tables
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import DeepCFRPolicy, save_checkpoint
from deepcfr.rnad import (
    ActionSequenceTransformer,
    Coach,
    NLHERNaDConfig,
    blueprint_coach,
    collate_sequences,
    encode_action_sequences_batch,
    train_rnad_nlhe,
)

CONFIG = NLHERNaDConfig(rounds=2, hands_per_round=64, min_players=3, max_players=9, d_model=32)


def _calling_net() -> NLHEDeepCFRNet:
    net = NLHEDeepCFRNet(NLHE_FEATURE_DIM, NUM_ACTIONS, 16, card_embed_dim=4, num_blocks=1)
    with torch.no_grad():
        net.head.bias[ACT_CHECK_CALL] = 60.0
    return net


def _tables(players: tuple[int, int], tournament_share: float = 0.0) -> TableBatch:
    return sample_tables(
        np.random.default_rng(1),
        400,
        players=players,
        stack_range_bb=(2.0, 200.0),
        tournament_share=tournament_share,
    )


def test_a_blueprint_knows_cash_tables_of_four_to_six_players_who_are_not_short() -> None:
    coach = blueprint_coach(DeepCFRPolicy(_calling_net()), CONFIG)
    tables = _tables((2, 9))
    players = (tables.stacks > 0).sum(axis=1)
    shortest = np.where(tables.stacks > 0, tables.stacks, 10**9).min(axis=1)
    known = coach.knows(tables)
    np.testing.assert_array_equal(known, np.isin(players, [4, 5, 6]) & (shortest >= 500))
    assert known.any()
    assert not coach.knows(_tables((4, 6), tournament_share=1.0)).any()


def test_a_coach_replaces_self_play_at_the_tables_it_knows() -> None:
    taught = []
    coach = Coach(
        knows=lambda tables: (tables.stacks > 0).sum(axis=1) == 5,
        teach=lambda _net, _opt, tables: taught.append(tables),
    )
    assert len(train_rnad_nlhe(CONFIG, coach).history) == CONFIG.rounds
    assert len(taught) == CONFIG.rounds
    assert all(((tables.stacks > 0).sum(axis=1) == 5).all() for tables in taught)
    # No table is left with four players, so the coach has nothing to teach.
    train_rnad_nlhe(replace(CONFIG, max_players=4), coach)
    assert len(taught) == CONFIG.rounds
    with pytest.raises(ValueError, match="leaves none for self-play"):
        train_rnad_nlhe(replace(CONFIG, min_players=5, max_players=5), coach)


def _share_of_opens_called(net: ActionSequenceTransformer) -> float:
    states = list(deal_tables(np.random.default_rng(5), _tables((6, 6))))
    for state in states:
        legal = state.legal_actions()
        smallest_raise = legal.mask().index(True, ACT_CHECK_CALL + 1)
        apply_abstract_action(state, smallest_raise, legal, in_place=True)
    legals = [state.legal_actions() for state in states]
    batch = collate_sequences(encode_action_sequences_batch(states, legals), torch.device("cpu"))
    return (net(*batch)[0].argmax(dim=1) == ACT_CHECK_CALL).float().mean().item()


def test_the_network_learns_to_play_like_its_blueprint(tmp_path: Path) -> None:
    net = _calling_net()
    config = replace(CONFIG, rounds=8, lr=5e-3, micro_batch_size=64, out_dir=str(tmp_path))
    coached = train_rnad_nlhe(config, blueprint_coach(DeepCFRPolicy(net), config))
    assert _share_of_opens_called(coached.net) > 0.95
    path = tmp_path / "blueprint.pt"
    saved = NLHETrainConfig(iterations=1)
    save_checkpoint(path, strategy_net=net, advantage_net=net, config=saved, iteration=1)
    raw = "--rounds 8 --hands-per-round 64 --min-players 3 --max-players 9 --d-model 32 --lr 5e-3"
    raw += f" --micro-batch-size 64 --device cpu --out-dir {tmp_path} --blueprint {path}"
    cli_main(["rnad-train", *raw.split()])
    weights = torch.load(tmp_path / "rnad_nlhe.pt", weights_only=False)["state_dict"]
    for name, weight in coached.net.state_dict().items():
        torch.testing.assert_close(weights[name], weight, msg=name)


def test_a_coach_needs_a_strategy() -> None:
    advantages = DeepCFRPolicy(_calling_net(), mode="advantage")
    with pytest.raises(ValueError, match="needs a strategy blueprint, got 'advantage'"):
        blueprint_coach(advantages, CONFIG)
