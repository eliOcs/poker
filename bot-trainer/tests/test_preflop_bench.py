"""Tests for Modern Poker Theory (Acevedo) preflop alignment benchmark."""

from pathlib import Path

from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.preflop_bench import evaluate_acevedo_preflop
from deepcfr.trainer_nlhe import DeepCFRPolicy


def test_acevedo_preflop_benchmark_runs_against_pluton_ranges() -> None:
    ranges_path = Path(__file__).resolve().parents[2] / "src" / "backend" / "learn-ranges.json"
    assert ranges_path.exists(), f"Missing {ranges_path}"

    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    policy = DeepCFRPolicy(net, mode="strategy", device="cpu")
    report = evaluate_acevedo_preflop(policy.predict_batch, ranges_path)
    assert len(report.spots) >= 8
    assert 0.0 <= report.overall_l1 <= 2.0
    assert 0.0 <= report.overall_top1 <= 1.0
