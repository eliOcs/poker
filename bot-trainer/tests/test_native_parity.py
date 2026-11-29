"""Behavioral tests for the C++/OpenMP native evaluator and traversal accelerator."""

import numpy as np
import pytest

from deepcfr.features import NLHE_FEATURE_DIM, POSTFLOP_EXTRA_OFFSET
from deepcfr.games.cards import CardId, compute_hand_strength_pct, evaluate_7cards_batch
from deepcfr.native import eval_7cards_native, hand_strength_pct_native, run_native_traversals


def test_native_7card_evaluator_matches_python_hand_ordering_and_ties() -> None:
    rng = np.random.default_rng(777)
    hands = np.array([rng.choice(52, size=7, replace=False) for _ in range(5000)], dtype=np.int32)
    py_scores = evaluate_7cards_batch(hands)
    c_scores = eval_7cards_native(hands)

    order = np.argsort(py_scores, kind="stable")
    py_sorted = py_scores[order]
    c_sorted = c_scores[order]
    assert np.array_equal(np.sign(np.diff(py_sorted)), np.sign(np.diff(c_sorted)))


def test_native_hand_strength_pct_matches_python() -> None:
    rng = np.random.default_rng(1234)
    for vis in (3, 4, 5):
        for _ in range(30):
            draw = rng.choice(52, size=2 + vis, replace=False).tolist()
            hole = (CardId(draw[0]), CardId(draw[1]))
            board = [CardId(c) for c in draw[2:]]
            py_hs = compute_hand_strength_pct(hole, board)
            c_hs = hand_strength_pct_native(hole, board)
            assert abs(py_hs - c_hs) < 1e-6, f"HS mismatch on vis={vis}: py={py_hs} vs c={c_hs}"


@pytest.mark.parametrize("chance_branches", [1, 2])
def test_native_traversal_batch_satisfies_cfr_invariants(chance_branches: int) -> None:
    def uniform_infer(_feats: np.ndarray, masks: np.ndarray) -> np.ndarray:
        mf = masks.astype(np.float32)
        return mf / np.maximum(mf.sum(axis=1, keepdims=True), 1.0)

    (af, am, ar), (sf, sm, sp), counts = run_native_traversals(
        uniform_infer,
        num_traversals=256,
        batch_size=128,
        stack_mode="variable",
        chance_branches=chance_branches,
        seed=42,
    )
    assert af.shape[1] == NLHE_FEATURE_DIM and sf.shape[1] == NLHE_FEATURE_DIM
    assert af.shape[0] == counts["adv_samples"] > 0
    assert sf.shape[0] == counts["strat_samples"] > 0
    assert np.isfinite(af).all() and np.isfinite(ar).all()
    assert np.isfinite(sf).all() and np.isfinite(sp).all()
    assert bool(am.any(axis=1).all()) and bool(sm.any(axis=1).all())

    extra = af[:, POSTFLOP_EXTRA_OFFSET:NLHE_FEATURE_DIM]
    assert float(extra.min()) >= 0.0 and float(extra.max()) <= 1.0
    assert float(extra[:, 0].max()) > 0.5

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


@pytest.mark.parametrize(
    "kwargs",
    [
        {"open_limp_pct": 20, "sizing_jitter_pct": 30},
        {"open_limp_pct": 20, "sizing_jitter_pct": 30, "turn_chance_branches": 2},
    ],
)
def test_native_traversal_v7_modes_preserve_cfr_invariants(kwargs: dict) -> None:
    def uniform_infer(_feats: np.ndarray, masks: np.ndarray) -> np.ndarray:
        mf = masks.astype(np.float32)
        return mf / np.maximum(mf.sum(axis=1, keepdims=True), 1.0)

    (af, am, ar), (sf, sm, sp), counts = run_native_traversals(
        uniform_infer,
        num_traversals=192,
        batch_size=96,
        stack_mode="variable",
        min_stack_bb=15.0,
        max_stack_bb=200.0,
        chance_branches=2,
        seed=99,
        **kwargs,
    )
    assert af.shape[0] == counts["adv_samples"] > 0
    assert sf.shape[0] == counts["strat_samples"] > 0
    assert np.isfinite(af).all() and np.isfinite(ar).all()
    assert np.isfinite(sf).all() and np.isfinite(sp).all()
    uniform_p = am.astype(np.float32) / am.sum(axis=1, keepdims=True)
    expected_regret = np.where(am, uniform_p * ar, 0.0).sum(axis=1)
    assert np.allclose(expected_regret, 0.0, atol=1e-4)
    assert float(np.abs(sp[~sm]).max()) == 0.0
    assert np.allclose(sp.sum(axis=1), 1.0, atol=1e-5)


def test_concrete_offtree_pools_produce_valid_duplicate_evals() -> None:
    from deepcfr.offtree_eval import ConcreteScriptedAgent, evaluate_offtree_pool

    hero = ConcreteScriptedAgent("offtree_postflop")
    for pool in ("limp_trapper", "offtree_preflop", "offtree_postflop", "donk_multiway", "home_game_mix"):
        res = evaluate_offtree_pool(hero, pool, num_deals=10, min_stack_bb=5.0, max_stack_bb=50.0, seed=7)
        assert res.hands_played == 60
        assert np.isfinite(res.mbb_per_hand) and np.isfinite(res.bb_seat_mbb)


def test_v7_reservoir_stratification_separates_preflop_spots_and_streets() -> None:
    import torch
    from deepcfr.features import encode_state
    from deepcfr.games.nlhe6max import (
        BIG_BLIND,
        CALL_ACTION,
        FOLD_ACTION,
        RaiseAction,
        apply_concrete_action,
        deal_hand,
        sample_random_hands,
    )
    from deepcfr.trainer_nlhe import nlhe_infoset_bucket_v7

    rng = np.random.default_rng(123)
    short_deals = sample_random_hands(rng, 25, stack_mode="variable", min_stack_bb=5.0, max_stack_bb=15.0)
    assert all(5 * BIG_BLIND <= st <= 15 * BIG_BLIND for d in short_deals for st in d.initial_stacks)

    holes = [(CardId(i * 2), CardId(i * 2 + 1)) for i in range(6)]
    board = (CardId(20), CardId(24), CardId(28), CardId(32), CardId(36))
    base = deal_hand(button=0, stacks=[100 * BIG_BLIND] * 6, hole=holes, board=board)

    pf_unraised = base.clone()
    pf_other_vs_rfi = apply_concrete_action(base, RaiseAction(to=250))

    st_bb = pf_other_vs_rfi.clone()
    for _ in range(4):
        apply_concrete_action(st_bb, FOLD_ACTION, in_place=True)
    pf_bb_vs_rfi = st_bb

    pf_3bet = apply_concrete_action(pf_bb_vs_rfi, RaiseAction(to=900))

    st_flop = apply_concrete_action(pf_bb_vs_rfi, CALL_ACTION)
    st_turn = apply_concrete_action(apply_concrete_action(st_flop, CALL_ACTION), CALL_ACTION)
    st_river = apply_concrete_action(apply_concrete_action(st_turn, CALL_ACTION), CALL_ACTION)

    spots = [pf_unraised, pf_bb_vs_rfi, pf_other_vs_rfi, pf_3bet, st_flop, st_turn, st_river]
    encoded = torch.from_numpy(np.stack([encode_state(st) for st in spots]))
    b_f32 = nlhe_infoset_bucket_v7(encoded).tolist()
    b_f16 = nlhe_infoset_bucket_v7(encoded.to(torch.float16)).tolist()
    assert len(set(b_f32)) == 7
    assert b_f32 == b_f16
