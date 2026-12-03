"""Tests for the Pluton Poker JSON-lines `serve` protocol adapter."""

import io
import json

import pytest
import torch

from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.serve import decide_request, run_serve_loop
from deepcfr.trainer_nlhe import DeepCFRPolicy, save_checkpoint


def test_serve_variable_stacks_and_off_tree_bet() -> None:
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    policy = DeepCFRPolicy(net, mode="strategy", device="cpu")

    req = {
        "id": 42,
        "button": 0,
        "stacks": [2500, 14000, 6300, 10000, 18000, 4200],
        "seat": 4,
        "hole": ["Ah", "Kd"],
        "board": [],
        "actions": [{"type": "raise", "to": 275}],
    }
    resp = decide_request(policy, req)
    assert resp["id"] == 42
    assert resp["source"] == "blueprint"
    assert len(resp["strategy"]) >= 1
    total_p = sum(c["p"] for c in resp["strategy"])
    assert abs(total_p - 1.0) < 1e-4
    for c in resp["strategy"]:
        if c["type"] == "raise":
            assert isinstance(c["to"], int) and c["to"] > 275


def test_serve_stdio_roundtrip(tmp_path) -> None:
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    ckpt_path = tmp_path / "model.pt"
    save_checkpoint(
        ckpt_path,
        strategy_net=net,
        advantage_net=net,
        config=NLHETrainConfig(iterations=1),
        iteration=1,
    )

    under_the_gun_seat = 5
    req_line = json.dumps(
        {
            "id": 7,
            "button": 2,
            "stacks": [8500, 12300, 10000, 4500, 19000, 7200],
            "seat": under_the_gun_seat,
            "hole": ["Qs", "Qc"],
            "board": [],
            "actions": [],
        }
    )
    stdin = io.StringIO(req_line + "\n")
    stdout = io.StringIO()
    stderr = io.StringIO()

    run_serve_loop(ckpt_path, device="cpu", stdin=stdin, stdout=stdout, stderr=stderr)
    lines = [json.loads(ln) for ln in stdout.getvalue().strip().splitlines()]
    assert len(lines) == 2
    assert lines[0]["ready"] is True
    assert lines[1]["id"] == 7
    assert lines[1]["source"] == "blueprint"
    assert sum(c["p"] for c in lines[1]["strategy"]) > 0.999


def test_serve_rejects_mismatched_board_and_fractional_inputs() -> None:
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    policy = DeepCFRPolicy(net, mode="strategy", device="cpu")

    with pytest.raises(ValueError, match="board length"):
        decide_request(
            policy,
            {
                "id": 1,
                "button": 0,
                "stacks": [10000] * 6,
                "seat": 3,
                "hole": ["Ah", "Kd"],
                "board": ["Qs", "Js", "2c"],
                "actions": [],
            },
        )

    with pytest.raises(ValueError, match="must be an integer"):
        decide_request(
            policy,
            {
                "id": 2,
                "button": 0,
                "stacks": [10000.5, 10000, 10000, 10000, 10000, 10000],
                "seat": 3,
                "hole": ["Ah", "Kd"],
                "board": [],
                "actions": [],
            },
        )


def test_serve_prunes_low_probability_softmax_tails_and_renormalizes() -> None:
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    with torch.no_grad():
        net.head.weight.zero_()
        net.head.bias.copy_(torch.tensor([3.0, 2.0, -2.0, -3.0, -4.0, -5.0, -5.0, -6.0]))
    policy = DeepCFRPolicy(net, mode="strategy", device="cpu")

    resp = decide_request(
        policy,
        {
            "id": 9,
            "button": 0,
            "stacks": [10000] * 6,
            "seat": 1,
            "hole": ["4s", "9c"],
            "board": [],
            "actions": [{"type": "fold"}] * 4,
        },
    )
    assert [c["type"] for c in resp["strategy"]] == ["fold", "call"]
    assert abs(sum(c["p"] for c in resp["strategy"]) - 1.0) < 1e-5
