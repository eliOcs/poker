"""Tests for the head-to-head subprocess BotEngine arena."""

import sys

from deepcfr.arena import PolicyConcretePlayer, SubprocessEnginePlayer, play_duplicate_match
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.trainer_nlhe import DeepCFRPolicy, save_checkpoint


def test_head_to_head_subprocess_arena_roundtrip(tmp_path) -> None:
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    ckpt = tmp_path / "model.pt"
    save_checkpoint(
        ckpt,
        strategy_net=net,
        advantage_net=net,
        config=NLHETrainConfig(iterations=1),
        iteration=1,
    )
    policy = DeepCFRPolicy(net, mode="strategy", device="cpu")
    local_player = PolicyConcretePlayer(policy)

    with SubprocessEnginePlayer(
        sys.executable, ["-m", "deepcfr.cli", "serve", "--blueprint", str(ckpt), "--device", "cpu"]
    ) as sub_player:
        res = play_duplicate_match(
            local_player,
            sub_player,
            focal_name="local",
            field_name="subprocess",
            num_deals=5,
            stack_mode="variable",
            seed=11,
        )
        assert res.hands_played == 30
        assert res.stack_mode == "variable"
