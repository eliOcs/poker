"""Behavioral tests for the C++/OpenMP native evaluator and traversal accelerator."""

import numpy as np
import pytest

from deepcfr.games.cards import evaluate_7cards_batch
from deepcfr.native import eval_7cards_native, run_native_traversals


def test_native_7card_evaluator_matches_python_hand_ordering_and_ties() -> None:
    rng = np.random.default_rng(777)
    hands = np.array([rng.choice(52, size=7, replace=False) for _ in range(5000)], dtype=np.int32)
    py_scores = evaluate_7cards_batch(hands)
    c_scores = eval_7cards_native(hands)

    order = np.argsort(py_scores, kind="stable")
    py_sorted = py_scores[order]
    c_sorted = c_scores[order]
    assert np.array_equal(np.sign(np.diff(py_sorted)), np.sign(np.diff(c_sorted)))


def test_native_traversal_batch_satisfies_cfr_invariants() -> None:
    def uniform_infer(_feats: np.ndarray, masks: np.ndarray) -> np.ndarray:
        mf = masks.astype(np.float32)
        return mf / np.maximum(mf.sum(axis=1, keepdims=True), 1.0)

    (af, am, ar), (sf, sm, sp), counts = run_native_traversals(
        uniform_infer,
        num_traversals=256,
        batch_size=128,
        stack_mode="variable",
        seed=42,
    )
    assert af.shape[0] == counts["adv_samples"] > 0
    assert sf.shape[0] == counts["strat_samples"] > 0
    assert np.isfinite(af).all() and np.isfinite(ar).all()
    assert np.isfinite(sf).all() and np.isfinite(sp).all()
    assert bool(am.any(axis=1).all()) and bool(sm.any(axis=1).all())

    uniform_p = am.astype(np.float32) / am.sum(axis=1, keepdims=True)
    expected_regret = np.where(am, uniform_p * ar, 0.0).sum(axis=1)
    assert np.allclose(expected_regret, 0.0, atol=1e-4)

    assert float(np.abs(sp[~sm]).max()) == 0.0
    assert np.allclose(sp.sum(axis=1), 1.0, atol=1e-5)


def test_native_traversal_propagates_callback_exception() -> None:
    def failing_infer(_feats: np.ndarray, _masks: np.ndarray) -> np.ndarray:
        raise RuntimeError("inference boom")

    with pytest.raises(RuntimeError, match="inference boom"):
        run_native_traversals(
            failing_infer,
            num_traversals=8,
            batch_size=8,
            stack_mode="fixed",
            seed=1,
        )
