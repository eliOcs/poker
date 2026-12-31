"""Tests for the head-to-head subprocess BotEngine arena."""

from __future__ import annotations

import json
import math
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.arena import (
    PolicyConcretePlayer,
    ScriptedConcretePlayer,
    SubprocessEnginePlayer,
    benchmark_external_engine,
    play_duplicate_match,
    state_to_engine_request,
)
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import (
    ACT_ALL_IN,
    ACT_CHECK_CALL,
    ACT_FOLD,
    ACT_RAISE_SMALL,
    NUM_ACTIONS,
    can_seat_raise,
    min_raise_to_amount,
)
from deepcfr.games.cards import CardId
from deepcfr.games.nlhe6max import apply_concrete_action, deal_hand, sample_random_hands
from deepcfr.games.nlhe6max_state import CALL_ACTION, ConcreteAction, NLHEState, RaiseAction
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import DeepCFRPolicy, save_checkpoint


def _sample_6max_state() -> NLHEState:
    return sample_random_hands(np.random.default_rng(7), 1, stack_mode="fixed")[0]


def test_head_to_head_subprocess_arena_and_benchmark_roundtrip(tmp_path: Path) -> None:
    torch.manual_seed(11)
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=32, card_embed_dim=8, num_blocks=1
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
    ranges_path = Path(__file__).resolve().parents[2] / "src" / "backend" / "learn-ranges.json"

    with SubprocessEnginePlayer(
        sys.executable, ["-m", "deepcfr.cli", "serve", "--blueprint", str(ckpt), "--device", "cpu"]
    ) as sub_player:
        res = play_duplicate_match(
            local_player,
            sub_player,
            focal_name="local",
            field_name="subprocess",
            num_deals=3,
            stack_mode="variable",
            seed=11,
        )
        assert res.focal_name == "local" and res.field_name == "subprocess"
        assert res.hands_played == 18 and res.stack_mode == "variable"
        assert math.isfinite(res.focal_mbb_per_hand) and res.ci95_mbb > 0.0
    sub_player.close()

    fold_net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=32, card_embed_dim=8, num_blocks=1
    )
    with torch.no_grad():
        fold_net.head.weight.zero_()
        fold_net.head.bias.zero_()
        fold_net.head.bias[ACT_FOLD] = 20.0
    fold_ckpt = tmp_path / "fold.pt"
    save_checkpoint(
        fold_ckpt,
        strategy_net=fold_net,
        advantage_net=fold_net,
        config=NLHETrainConfig(iterations=1),
        iteration=1,
    )
    with SubprocessEnginePlayer(
        sys.executable,
        ["-m", "deepcfr.cli", "serve", "--blueprint", str(fold_ckpt), "--device", "cpu"],
    ) as fold_sub:
        evals_no_pre, no_pre = benchmark_external_engine(fold_sub, deals=2, seed=5)
        assert [e.opponent_name for e in evals_no_pre] == ["station", "tag_rec", "mixed"]
        assert all(e.hands_played == 12 for e in evals_no_pre) and no_pre is None
        assert evals_no_pre[0].mbb_per_hand == pytest.approx(-250.0)
        assert evals_no_pre[0].ci95_mbb == pytest.approx(0.0, abs=1e-9)

        _evals_with_pre, pre_report = benchmark_external_engine(
            fold_sub, ranges_json_path=ranges_path, deals=1, seed=5
        )
        assert len(pre_report.spots) == 13
        assert pre_report.overall_l1 == pytest.approx(0.65919373, abs=1e-6)
        assert pre_report.overall_top1 == pytest.approx(0.68269179, abs=1e-6)
        assert pre_report.overall_allin_freq == pytest.approx(0.0)
        assert all(spot.bot_vpip == pytest.approx(0.0) for spot in pre_report.spots)

    nit = ScriptedConcretePlayer("nit")
    mirror = play_duplicate_match(
        nit, nit, focal_name="nit", field_name="nit", num_deals=3, stack_mode="fixed", seed=7
    )
    assert mirror.hands_played == 18
    assert mirror.focal_mbb_per_hand == pytest.approx(0.0, abs=1e-9)
    assert mirror.ci95_mbb == pytest.approx(0.0, abs=1e-9)


def test_arena_protocol_validation_preflop_mapping_and_runaway_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    two_player = deal_hand(
        button=0,
        stacks=[10000, 10000],
        hole=[(CardId(0), CardId(1)), (CardId(2), CardId(3))],
        board=[CardId(4), CardId(5), CardId(6), CardId(7), CardId(8)],
    )
    with pytest.raises(ValueError, match="Expected 6 or 9 stacks"):
        state_to_engine_request(two_player, 0)

    with pytest.raises(RuntimeError, match="exited before ready"):
        SubprocessEnginePlayer(sys.executable, ["-c", "import sys; sys.exit(1)"])

    bad_ready_pid_file = tmp_path / "bad_ready.pid"
    with pytest.raises(RuntimeError, match="Expected ready message"):
        SubprocessEnginePlayer(
            sys.executable,
            [
                "-c",
                "import os, pathlib, sys; "
                "pathlib.Path(sys.argv[1]).write_text(str(os.getpid())); "
                "print('{\"ready\": false}', flush=True); sys.stdin.readline()",
                str(bad_ready_pid_file),
            ],
        )
    with pytest.raises(ProcessLookupError):
        os.kill(int(bad_ready_pid_file.read_text()), 0)

    with (
        SubprocessEnginePlayer(
            sys.executable,
            ["-c", "import sys; print('{\"ready\": true}', flush=True); sys.stdin.readline()"],
        ) as eof_engine,
        pytest.raises(RuntimeError, match="closed stdout unexpectedly"),
    ):
        eof_engine.query_strategy(_sample_6max_state())

    pid_file = tmp_path / "stubborn.pid"
    stubborn = SubprocessEnginePlayer(
        sys.executable,
        [
            "-c",
            "import os, pathlib, sys, time; "
            "pathlib.Path(sys.argv[1]).write_text(str(os.getpid())); "
            "print('{\"ready\": true}', flush=True); time.sleep(30)",
            str(pid_file),
        ],
    )
    stubborn_pid = int(pid_file.read_text())
    real_wait = subprocess.Popen.wait
    timed_out = False

    def timeout_once(self: subprocess.Popen[str], timeout: float | None = None) -> int:
        nonlocal timed_out
        if not timed_out and timeout is not None:
            timed_out = True
            raise subprocess.TimeoutExpired(self.args, timeout)
        return real_wait(self, timeout=timeout)

    with monkeypatch.context() as mp:
        mp.setattr(subprocess.Popen, "wait", timeout_once)
        stubborn.close()
    with pytest.raises(ProcessLookupError):
        os.kill(stubborn_pid, 0)

    st = _sample_6max_state()
    bad_responses = [
        ("[]", "non-object JSON"),
        (json.dumps({"id": 999, "source": "blueprint", "strategy": []}), "!= expected"),
        (json.dumps({"id": 2, "error": "boom"}), "Bot engine error: boom"),
        (json.dumps({"id": 3, "source": "oracle", "strategy": []}), "invalid source"),
        (json.dumps({"id": 4, "source": "blueprint", "strategy": []}), "empty/invalid strategy"),
        (
            json.dumps({"id": 5, "source": "blueprint", "strategy": ["fold"]}),
            "Invalid strategy choice",
        ),
        (
            json.dumps({"id": 6, "source": "blueprint", "strategy": [{"type": "fold", "p": -0.1}]}),
            "Invalid strategy probability",
        ),
        (
            json.dumps(
                {"id": 7, "source": "blueprint", "strategy": [{"type": "raise", "to": 1, "p": 1.0}]}
            ),
            "Invalid strategy choice",
        ),
        (
            json.dumps({"id": 8, "source": "blueprint", "strategy": [{"type": "fold", "p": 0.0}]}),
            "invalid total probability",
        ),
    ]
    script = (
        "import json, sys\n"
        "lines = json.loads(sys.argv[1])\n"
        "print('{\"ready\": true}', flush=True)\n"
        "for line in lines:\n"
        "    if not sys.stdin.readline(): break\n"
        "    print(line, flush=True)\n"
    )
    with SubprocessEnginePlayer(
        sys.executable, ["-c", script, json.dumps([raw for raw, _ in bad_responses])]
    ) as bad_engine:
        for _raw, pattern in bad_responses:
            with pytest.raises(RuntimeError, match=pattern):
                bad_engine.query_strategy(st)

    facing_open = _sample_6max_state()
    apply_concrete_action(facing_open, RaiseAction(to=300), in_place=True)
    mixed_resp = json.dumps(
        {
            "id": 0,
            "source": "blueprint",
            "strategy": [
                {"type": "fold", "p": 1.0},
                {"type": "call", "p": 2.0},
                {"type": "raise", "to": 900, "p": 3.0},
                {"type": "raise", "to": 10000, "p": 4.0},
            ],
        }
    )
    mixed_resp_id1 = json.dumps({**json.loads(mixed_resp), "id": 1})
    max_f = sys.float_info.max
    ulp_max = math.ulp(max_f)
    near_max_resp = json.dumps(
        {
            "id": 2,
            "source": "blueprint",
            "strategy": [
                {"type": "call", "p": 0.55 * ulp_max},
                {"type": "raise", "to": 900, "p": 0.55 * ulp_max},
                {"type": "fold", "p": max_f - ulp_max},
            ],
        }
    )
    with SubprocessEnginePlayer(
        sys.executable,
        ["-c", script, json.dumps([mixed_resp, mixed_resp_id1, near_max_resp])],
    ) as mix_engine:
        normalized = mix_engine.query_strategy(facing_open)
        assert [c.p for c in normalized] == pytest.approx([0.1, 0.2, 0.3, 0.4])
        probs = mix_engine.predict_batch_for_preflop_bench([facing_open, facing_open])
    expected = np.zeros((2, NUM_ACTIONS), dtype=np.float32)
    expected[0, ACT_FOLD] = 0.1
    expected[0, ACT_CHECK_CALL] = 0.2
    expected[0, ACT_RAISE_SMALL] = 0.3
    expected[0, ACT_ALL_IN] = 0.4
    expected[1, ACT_FOLD] = 1.0
    assert np.allclose(probs, expected, atol=1e-6)

    class _MinRaisePlayer:
        def decide_concrete(self, state: NLHEState, _rng: np.random.Generator) -> ConcreteAction:
            s = state.acting_seat
            if s % 3 == 0 and can_seat_raise(
                state.can_reopen(s), state.seat_stack(s), state.current_bet, state.street_bets[s]
            ):
                min_to = min_raise_to_amount(
                    state.current_bet, state.last_raise_size, state.big_blind
                )
                return RaiseAction(to=min(min_to, state.street_bets[s] + state.seat_stack(s)))
            return CALL_ACTION

    min_raiser = _MinRaisePlayer()
    with pytest.raises(RuntimeError, match="exceeded 120 actions"):
        play_duplicate_match(
            min_raiser,
            min_raiser,
            focal_name="min1",
            field_name="min2",
            num_deals=1,
            stack_mode="fixed",
            seed=1,
        )
