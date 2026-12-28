"""Tests for training a fresh opponent against a fixed policy."""

from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch
from scripted_policies import AlwaysFold

from deepcfr.cli import main as cli_main
from deepcfr.games.tables import sample_tables
from deepcfr.rnad import (
    ActionSequenceTransformer,
    NLHERNaDConfig,
    play_match,
    rnad_policy,
    train_attacker,
    train_rnad_nlhe,
)

ATTACK = NLHERNaDConfig(
    rounds=25,
    hands_per_round=256,
    min_players=3,
    max_players=3,
    d_model=32,
    eta=0.0,
    lr=3e-3,
    exploration_eps=0.1,
)


def _winnings(hero: ActionSequenceTransformer, target: ActionSequenceTransformer) -> float:
    tables = sample_tables(
        np.random.default_rng(9), 400, players=(3, 3), stack_range_bb=(20.0, 200.0)
    )
    device = torch.device("cpu")
    return play_match(
        rnad_policy(hero), rnad_policy(target), tables, seed=1, device=device
    ).bb_per_100


def test_attacker_learns_to_steal_from_players_who_always_fold() -> None:
    torch.manual_seed(0)
    start, target = ActionSequenceTransformer(d_model=32), AlwaysFold(d_model=32)
    weights = {name: weight.clone() for name, weight in start.state_dict().items()}
    attacker = train_attacker(rnad_policy(target), start, ATTACK)
    # Raising every hand wins 100 BB/100 three-handed from them.
    assert _winnings(attacker, target) > max(40.0, _winnings(start.eval(), target) + 20.0)
    assert all(torch.equal(start.state_dict()[name], weights[name]) for name in weights)


def test_an_attacker_cannot_be_regularized() -> None:
    net = ActionSequenceTransformer(d_model=32)
    with pytest.raises(ValueError, match="eta must be 0"):
        train_attacker(rnad_policy(net), net, replace(ATTACK, eta=0.2))


def test_rnad_attack_cli_scores_the_attacker_on_new_deals(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    trained = train_rnad_nlhe(
        NLHERNaDConfig(rounds=1, hands_per_round=8, d_model=32, out_dir=str(tmp_path))
    )
    raw = "--rounds 2 --hands-per-round 16 --deals 5 --max-players 3 --min-players 3 --device cpu"
    checkpoint = str(trained.checkpoint_path)
    cli_main(["rnad-attack", "--start", checkpoint, "--opponent", checkpoint, *raw.split()])
    assert capsys.readouterr().out.startswith("[RNaD Attack] deals=5 | hands=15 | ")
