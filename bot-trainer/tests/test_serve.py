"""Tests for the Pluton Poker JSON-lines `serve` protocol adapter."""

import io
import json

import pytest
import torch

from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import DeepCFRPolicy, save_checkpoint
from deepcfr.serve import (
    MAX_JS_SAFE_INT,
    decide_request,
    run_serve_loop,
)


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
    with torch.no_grad():
        net.head.weight.zero_()
        net.head.bias.copy_(torch.tensor([3.0, 0.0, 2.0, -5.0, -5.0, -5.0, -5.0, -5.0]))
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
    stdin = io.StringIO(
        "\n"
        + req_line
        + "\n"
        + "{bad json\n"
        + "[]\n"
        + json.dumps({"id": True})
        + "\n"
        + json.dumps({"id": 99, "stacks": []})
        + "\n"
    )
    stdout = io.StringIO()
    stderr = io.StringIO()

    run_serve_loop(ckpt_path, device="cpu", stdin=stdin, stdout=stdout, stderr=stderr)
    lines = [json.loads(ln) for ln in stdout.getvalue().strip().splitlines()]
    assert len(lines) == 6
    assert lines[0] == {"ready": True, "infosets": 1}
    assert lines[1] == {
        "id": 7,
        "source": "blueprint",
        "strategy": [
            {"type": "fold", "p": 0.731059},
            {"type": "raise", "to": 250, "p": 0.268941},
        ],
    }
    assert lines[2]["id"] is None and "Expecting property name" in lines[2]["error"]
    assert lines[3]["id"] is None and "must be a JSON object" in lines[3]["error"]
    assert lines[4]["id"] is None and "must be an integer" in lines[4]["error"]
    assert lines[5]["id"] == 99 and "expected 6 or 9 stacks" in lines[5]["error"]


def test_serve_rejects_invalid_requests_and_non_finite_policy() -> None:
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    policy = DeepCFRPolicy(net, mode="strategy", device="cpu")
    base: dict[str, object] = {
        "id": 1,
        "button": 0,
        "stacks": [10000] * 6,
        "seat": 3,
        "hole": ["Ah", "Kd"],
        "board": [],
        "actions": [],
    }
    cases: list[tuple[dict[str, object], str]] = [
        ({**base, "id": MAX_JS_SAFE_INT + 1}, "safe integer range"),
        ({**base, "stacks": [10000.5, 10000, 10000, 10000, 10000, 10000]}, "must be an integer"),
        ({**base, "stacks": [10000] * 5}, "expected 6 or 9 stacks"),
        ({**base, "stacks": [-1, 10000, 10000, 10000, 10000, 10000]}, "non-negative"),
        ({**base, "button": 6}, "out of range"),
        ({**base, "hole": ["Ah"]}, "list of 2 card strings"),
        ({**base, "board": "Qs"}, "list of card strings"),
        ({**base, "board": ["Qs", "Js"]}, "invalid board length"),
        ({**base, "board": ["Qs", "Js", "2c"]}, "board length"),
        ({**base, "hole": ["Ah", "Ah"]}, "duplicate card"),
        ({**base, "actions": ["fold"]}, "list of objects"),
        ({**base, "actions": [{"type": "raise", "to": 0}]}, "must be positive"),
        ({**base, "actions": [{"type": "shove"}]}, "unknown action type"),
        ({**base, "actions": [{"type": "fold"}] * 5}, "replayed hand is terminal"),
        ({**base, "seat": 4}, "expected seat 4 to act"),
        ({**base, "stacks": [10000] * 9}, "blueprint plays at most 6 seats"),
        ({**base, "tournament": {"prizes": [2, 1], "others": []}}, "does not play for prizes"),
        ({**base, "tournament": None}, "tournament must list prizes and others"),
        ({**base, "tournament": {"prizes": [2]}}, "tournament must list prizes and others"),
        ({**base, "tournament": {"prizes": [], "others": []}}, "prizes must fall"),
        ({**base, "tournament": {"prizes": ["2"], "others": []}}, "prizes must fall"),
        ({**base, "tournament": {"prizes": [1, 2], "others": []}}, "prizes must fall"),
        ({**base, "tournament": {"prizes": [1, 1], "others": []}}, "prizes must fall"),
        ({**base, "tournament": {"prizes": [1, -1], "others": []}}, "prizes must fall"),
        ({**base, "tournament": {"prizes": [1], "others": [0]}}, "stacks must be positive"),
    ]
    for bad_req, pattern in cases:
        with pytest.raises(ValueError, match=pattern):
            decide_request(policy, bad_req)

    with torch.no_grad():
        net.head.bias.fill_(float("nan"))
    with pytest.raises(RuntimeError, match="invalid probability"):
        decide_request(policy, base)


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
