"""Tests for Modern Poker Theory (Acevedo) preflop alignment benchmark."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import ACT_ALL_IN, ACT_CHECK_CALL, NUM_ACTIONS
from deepcfr.games.nlhe6max_state import NLHEState
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.policy import DeepCFRPolicy
from deepcfr.preflop_bench import evaluate_acevedo_preflop


def test_acevedo_preflop_benchmark_runs_against_pluton_ranges() -> None:
    ranges_path = Path(__file__).resolve().parents[2] / "src" / "backend" / "learn-ranges.json"
    assert ranges_path.exists(), f"Missing {ranges_path}"

    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    policy = DeepCFRPolicy(net, mode="strategy", device="cpu")
    report = evaluate_acevedo_preflop(policy.predict_batch, ranges_path)
    assert len(report.spots) == 13
    assert 0.0 <= report.overall_l1 <= 2.0
    assert 0.0 <= report.overall_top1 <= 1.0


def test_preflop_benchmark_combo_weighting_and_input_validation(tmp_path: Path) -> None:
    mini_path = tmp_path / "mini.json"
    mini_path.write_text(
        json.dumps(
            {
                "BB_VS_BTN_OPEN": {
                    "actions": ["fold", "call", "raise"],
                    "hands": {
                        "AA": [0, 0, 100],
                        "KK": [0, 0, 0],
                        "72o": [100, 0, 0],
                    },
                }
            }
        )
    )

    def fixed_policy(states: list[NLHEState]) -> np.ndarray:
        out = np.zeros((len(states), NUM_ACTIONS), dtype=np.float64)
        out[0, ACT_ALL_IN] = 1.0
        out[1, ACT_CHECK_CALL] = 1.0
        return out

    report = evaluate_acevedo_preflop(fixed_policy, mini_path, spots=("BB_VS_BTN_OPEN",))
    spot = report.spots[0]
    assert spot.chart_key == "BB_VS_BTN_OPEN"
    assert spot.mean_l1 == pytest.approx(4.0 / 3.0)
    assert spot.top1_agreement == pytest.approx(1.0 / 3.0)
    assert spot.bot_vpip == pytest.approx(1.0)
    assert spot.ref_vpip == pytest.approx(1.0 / 3.0)
    assert spot.bot_allin_freq == pytest.approx(1.0 / 3.0)
    assert report.overall_l1 == pytest.approx(4.0 / 3.0)
    assert report.overall_top1 == pytest.approx(1.0 / 3.0)
    assert report.overall_allin_freq == pytest.approx(1.0 / 3.0)

    def uniform_policy(states: list[NLHEState]) -> np.ndarray:
        return np.full((len(states), NUM_ACTIONS), 1.0 / NUM_ACTIONS, dtype=np.float64)

    bad_payloads: list[tuple[object, tuple[str, ...], str]] = [
        ([], ("LJ",), "root must be an object"),
        ({"LJ": []}, ("LJ",), "must be an object"),
        ({"LJ": {"actions": [], "hands": {}}}, ("LJ",), "invalid actions"),
        (
            {"BB_VS_BTN_OPEN": {"actions": ["minclick"], "hands": {}}},
            ("BB_VS_BTN_OPEN",),
            "unknown chart action label",
        ),
        ({"BB_VS_BTN_OPEN": {"actions": ["fold"], "hands": []}}, ("BB_VS_BTN_OPEN",), "hands map"),
        (
            {"BB_VS_BTN_OPEN": {"actions": ["fold"], "hands": {"2As": [100]}}},
            ("BB_VS_BTN_OPEN",),
            "invalid 169-class hand label",
        ),
        (
            {"BB_VS_BTN_OPEN": {"actions": ["fold", "call"], "hands": {"AA": [100]}}},
            ("BB_VS_BTN_OPEN",),
            "row length",
        ),
        (
            {"BB_VS_BTN_OPEN": {"actions": ["fold"], "hands": {"AA": [105]}}},
            ("BB_VS_BTN_OPEN",),
            "invalid frequency",
        ),
        (
            {"LJ": {"actions": ["fold"], "hands": {"AA": [0]}}},
            ("LJ",),
            "expected 100",
        ),
        (
            {"BB_VS_BTN_OPEN": {"actions": ["fold"], "hands": {"AA": [50]}}},
            ("BB_VS_BTN_OPEN",),
            "expected 0 or 100",
        ),
        (
            {"LJ": {"actions": ["fold"], "hands": {"AA": [100]}}},
            ("LJ",),
            "expected 169",
        ),
        (
            {"BB_VS_BTN_OPEN": {"actions": ["fold"], "hands": {"AA": [100]}}},
            ("CO",),
            "not found",
        ),
        (
            {"LJ_VS_BTN_OPEN": {"actions": ["fold"], "hands": {"AA": [100]}}},
            ("LJ_VS_BTN_OPEN",),
            "Unsupported preflop chart scenario",
        ),
        (
            {"BTN_RAISE_LJ": {"actions": ["fold"], "hands": {"AA": [100]}}},
            ("BTN_RAISE_LJ",),
            "Unsupported preflop chart scenario",
        ),
        (
            {"BAD_SPOT": {"actions": ["fold"], "hands": {"AA": [100]}}},
            ("BAD_SPOT",),
            "Unsupported preflop chart scenario",
        ),
        (
            {"BB_VS_BTN_OPEN": {"actions": ["fold"], "hands": {"AA": [0]}}},
            ("BB_VS_BTN_OPEN",),
            "no active hands",
        ),
        (
            {"BB_VS_BTN_OPEN": {"actions": ["fold"], "hands": {"AA": [100]}}},
            (),
            "no benchmark spots",
        ),
    ]
    for idx, (payload, spots, pattern) in enumerate(bad_payloads):
        p = tmp_path / f"bad_{idx}.json"
        p.write_text(json.dumps(payload))
        with pytest.raises(ValueError, match=pattern):
            evaluate_acevedo_preflop(uniform_policy, p, spots=spots)

    for bad_fn, pattern in [
        (lambda st: np.zeros((len(st), 3)), "Expected policy output shape"),
        (lambda st: np.full((len(st), NUM_ACTIONS), float("nan")), "negative or non-finite"),
        (lambda st: np.full((len(st), NUM_ACTIONS), 0.5), "do not sum to 1"),
    ]:
        with pytest.raises(ValueError, match=pattern):
            evaluate_acevedo_preflop(bad_fn, mini_path, spots=("BB_VS_BTN_OPEN",))
