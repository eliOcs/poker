"""Cross-runtime parity tests between PyTorch Deep CFR serving and the Node.js .dcp engine."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import numpy as np
import torch

from deepcfr.export import export_policy_dcp
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.games.cards import format_card
from deepcfr.games.nlhe6max import apply_abstract_action, sample_random_hands
from deepcfr.games.nlhe6max_state import (
    VISIBLE_BOARD_CARDS,
    CallRecord,
    FoldedSeat,
    FoldRecord,
    NLHEState,
    RaiseRecord,
)
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.policy import DeepCFRPolicy, load_policy
from deepcfr.serve import (
    SEAT_INDEX_BY_INT,
    EngineRequestDict,
    ProtocolActionDict,
    decide_request,
)

NODE_SERVE_SCRIPT = Path(__file__).resolve().parents[2] / "src" / "backend" / "deepcfr" / "serve.js"


def state_to_protocol_request(state: NLHEState, req_id: int) -> EngineRequestDict:
    actions: list[ProtocolActionDict] = []
    for rec in state.history:
        if isinstance(rec.action, FoldRecord):
            actions.append({"type": "fold"})
        elif isinstance(rec.action, CallRecord):
            actions.append({"type": "call"})
        elif isinstance(rec.action, RaiseRecord):
            actions.append({"type": "raise", "to": rec.action.to})
    hero = SEAT_INDEX_BY_INT[state.acting_seat]
    vis = VISIBLE_BOARD_CARDS[state.street]
    request: EngineRequestDict = {
        "id": req_id,
        "button": SEAT_INDEX_BY_INT[state.button],
        "stacks": tuple(state.initial_stacks),
        "seat": hero,
        "hole": (format_card(state.hole[hero][0]), format_card(state.hole[hero][1])),
        "board": [format_card(state.board[i]) for i in range(vis)],
        "actions": actions,
    }
    if state.stakes is not None:
        prizes = state.stakes.prizes[state.stakes.prizes > 0].tolist()
        request["tournament"] = {"prizes": prizes, "others": state.stakes.others.tolist()}
    return request


def test_dcp_export_and_nodejs_parity_against_pytorch(tmp_path: Path) -> None:
    torch.manual_seed(123)
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    with torch.no_grad():
        net.head.weight.normal_(0.0, 0.25)
        net.head.bias.normal_(0.0, 0.1)

    ckpt_path = tmp_path / "model.pt"
    torch.save(
        {
            "version": 1,
            "iteration": 12,
            "config": {},
            "arch": {
                "feature_dim": NLHE_FEATURE_DIM,
                "num_actions": NUM_ACTIONS,
                "hidden_dim": 64,
                "card_embed_dim": 16,
                "num_blocks": 2,
            },
            "strategy_state_dict": net.state_dict(),
            "advantage_state_dict": net.state_dict(),
            "metrics": {},
        },
        ckpt_path,
    )

    dcp_path = export_policy_dcp(ckpt_path, tmp_path / "model.dcp")
    policy, _ = load_policy(ckpt_path, device="cpu", mode="strategy")

    rng = np.random.default_rng(2026)
    requests: list[EngineRequestDict] = []
    hands = sample_random_hands(
        rng, 25, stack_mode="variable", min_stack_bb=15.0, max_stack_bb=200.0
    )
    req_id = 1
    for st in hands:
        steps = 0
        while not st.is_terminal and steps < 12:
            live = sum(not isinstance(seat, FoldedSeat) for seat in st.seats)
            if len(requests) < 60 and live > 2:  # Node solves smaller subgames by search.
                requests.append(state_to_protocol_request(st, req_id))
                req_id += 1
            legal = st.legal_actions()
            choice = legal.actions[int(rng.integers(0, len(legal.actions)))]
            apply_abstract_action(st, choice.action_id, legal, in_place=True)
            steps += 1

    assert_node_serves_policy(dcp_path, policy, requests, infosets=12)


def assert_node_serves_policy(
    model_path: Path, policy: DeepCFRPolicy, requests: list[EngineRequestDict], *, infosets: int
) -> None:
    stdin_lines = "\n".join(json.dumps(r) for r in requests) + "\n"
    proc = subprocess.run(
        ["node", str(NODE_SERVE_SCRIPT), "serve", "--blueprint", str(model_path)],
        input=stdin_lines,
        text=True,
        capture_output=True,
        check=True,
        timeout=20,
    )
    out_lines = [line for line in proc.stdout.splitlines() if line.strip()]
    ready = json.loads(out_lines[0])
    assert ready == {"ready": True, "infosets": infosets}
    assert len(out_lines) == 1 + len(requests)

    max_prob_diff = 0.0
    for req, line in zip(requests, out_lines[1:], strict=True):
        py_resp = decide_request(policy, json.loads(json.dumps(req)))
        js_resp = json.loads(line)
        assert js_resp["id"] == py_resp["id"]
        assert js_resp["source"] == py_resp["source"] == "blueprint"

        py_map = {(c["type"], c.get("to")): c["p"] for c in py_resp["strategy"]}
        js_map = {(c["type"], c.get("to")): c["p"] for c in js_resp["strategy"]}
        assert set(py_map.keys()) == set(js_map.keys()), f"Action menu mismatch on req {req['id']}"
        for key in py_map:
            diff = abs(py_map[key] - js_map[key])
            max_prob_diff = max(max_prob_diff, diff)
            assert diff < 1e-4, f"Prob mismatch on {key}: py={py_map[key]} vs js={js_map[key]}"

    assert max_prob_diff < 1e-4
