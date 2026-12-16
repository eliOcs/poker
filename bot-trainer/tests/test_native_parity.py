"""Behavioral tests for the C++/OpenMP native evaluator and traversal accelerator."""

import numpy as np
import pytest

from deepcfr.features import (
    NLHE_FEATURE_DIM,
    POSITION_OFFSET,
    POSTFLOP_EXTRA_OFFSET,
    SCALAR_OFFSET,
    SEAT_OFFSET,
    STREET_OFFSET,
    V6_EXTRA_OFFSET,
)
from deepcfr.games.cards import CardId, compute_hand_strength_pct, evaluate_7cards_batch
from deepcfr.native import (
    eval_7cards_native,
    hand_strength_pct_native,
    run_native_traversals,
    stream_native_traversals,
    stream_policy_rollouts,
)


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


@pytest.mark.parametrize("depth", [10, 150])
def test_native_variable_deals_omit_standard_stacks_outside_the_range(depth: int) -> None:
    def check_opening_stacks(features: np.ndarray, masks: np.ndarray) -> np.ndarray:
        opening = features[:, SCALAR_OFFSET + 6] == 0
        np.testing.assert_allclose(features[opening, SCALAR_OFFSET + 3], np.log1p(depth) / 5)
        return masks / masks.sum(axis=1, keepdims=True, dtype=np.float32)

    run_native_traversals(
        check_opening_stacks,
        num_traversals=96,
        batch_size=96,
        stack_mode="variable",
        min_stack_bb=depth,
        max_stack_bb=depth,
        seed=42,
    )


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


def test_stream_native_traversals_matches_batched_output_and_propagates_errors() -> None:
    def uniform_infer(_feats: np.ndarray, masks: np.ndarray) -> np.ndarray:
        mf = masks.astype(np.float32)
        return mf / np.maximum(mf.sum(axis=1, keepdims=True), 1.0)

    batched_adv, batched_strat, batched_counts = run_native_traversals(
        uniform_infer,
        num_traversals=192,
        batch_size=64,
        stack_mode="variable",
        chance_branches=2,
        seed=77,
    )
    waves_adv: list[tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    waves_strat: list[tuple[np.ndarray, np.ndarray, np.ndarray]] = []

    def on_wave(
        adv_w: tuple[np.ndarray, np.ndarray, np.ndarray],
        strat_w: tuple[np.ndarray, np.ndarray, np.ndarray],
    ) -> None:
        waves_adv.append((adv_w[0].copy(), adv_w[1].copy(), adv_w[2].copy()))
        waves_strat.append((strat_w[0].copy(), strat_w[1].copy(), strat_w[2].copy()))

    stream_counts = stream_native_traversals(
        uniform_infer,
        on_wave,
        num_traversals=192,
        batch_size=64,
        stack_mode="variable",
        chance_branches=2,
        seed=77,
    )
    assert len(waves_adv) == 3 and stream_counts == batched_counts
    for idx in range(3):
        assert np.array_equal(np.concatenate([w[idx] for w in waves_adv], axis=0), batched_adv[idx])
        assert np.array_equal(
            np.concatenate([w[idx] for w in waves_strat], axis=0), batched_strat[idx]
        )

    def failing_wave(
        _a: tuple[np.ndarray, np.ndarray, np.ndarray], _s: tuple[np.ndarray, np.ndarray, np.ndarray]
    ) -> None:
        raise RuntimeError("wave boom")

    with pytest.raises(RuntimeError, match="wave boom"):
        stream_native_traversals(
            uniform_infer,
            failing_wave,
            num_traversals=16,
            batch_size=8,
            stack_mode="fixed",
            seed=2,
        )


def test_native_streamed_training_handles_overflowing_weighted_reservoirs() -> None:
    import torch

    from deepcfr.games.nlhe6max import sample_random_hands
    from deepcfr.nlhe_train_config import NativeTraversal, NLHETrainConfig
    from deepcfr.reservoir import ReservoirBuffer
    from deepcfr.trainer_nlhe import UniformReservoir, train_deep_cfr_nlhe

    torch.manual_seed(11)
    cap, n_waves, wave_n = 200, 6, 80
    buf_stream = ReservoirBuffer(capacity=cap, feature_dim=2, num_actions=2, weighted=True)
    buf_batch = ReservoirBuffer(capacity=cap, feature_dim=2, num_actions=2, weighted=True)
    all_t, all_w = [], []
    for it in (1.0, 2.0, 3.0):
        w_val = it**2
        it_f, it_m, it_t, it_w = [], [], [], []
        for _ in range(n_waves):
            f = torch.full((wave_n, 2), it)
            m = torch.ones((wave_n, 2), dtype=torch.bool)
            t = torch.full((wave_n, 2), it)
            w = torch.full((wave_n,), w_val)
            buf_stream.add_batch(f, m, t, w)
            it_f.append(f)
            it_m.append(m)
            it_t.append(t)
            it_w.append(w)
        buf_batch.add_batch(torch.cat(it_f), torch.cat(it_m), torch.cat(it_t), torch.cat(it_w))
        all_t.extend(it_t)
        all_w.extend(it_w)

    exact_mean = float((torch.cat(all_t)[:, 0] * torch.cat(all_w)).sum() / torch.cat(all_w).sum())
    _, _, s_t, s_w = buf_stream.sample(4096)
    _, _, b_t, b_w = buf_batch.sample(4096)
    assert abs(float((s_t[:, 0] * s_w).sum() / s_w.sum()) - exact_mean) < 0.08
    assert abs(float((b_t[:, 0] * b_w).sum() / b_w.sum()) - exact_mean) < 0.08

    def make_cfg(weight_power: float) -> NLHETrainConfig:
        return NLHETrainConfig(
            iterations=3,
            traversals_per_iter=24,
            traversal_batch_size=8,
            adv_train_steps=4,
            strat_train_steps=4,
            batch_size=16,
            hidden_dim=32,
            card_embed_dim=8,
            num_blocks=1,
            adv_buffer_capacity=64,
            strat_buffer_capacity=64,
            max_nodes_per_hand=24,
            adv_weight_power=weight_power,
            strat_weight_power=weight_power,
            traversal=NativeTraversal(),
            storage=UniformReservoir(),
            seed=55,
            device="cpu",
            use_cuda_graph=False,
            use_amp=False,
        )

    p_quad, s_quad = train_deep_cfr_nlhe(make_cfg(2.0))
    p_flat, s_flat = train_deep_cfr_nlhe(make_cfg(0.0))
    assert p_quad is not None and p_flat is not None
    assert s_quad["adv_buf_size"] == 64 and s_quad["strat_buf_size"] == 64
    assert np.isfinite(s_quad["final_strat_loss"])
    assert all(np.isfinite(row["adv_loss"]) for row in s_quad["iter_logs"])
    assert s_quad["iter_logs"][0]["adv_loss"] == pytest.approx(s_flat["iter_logs"][0]["adv_loss"])
    probe_states = sample_random_hands(np.random.default_rng(7), 8, stack_mode="variable")
    probs_quad = p_quad.predict_batch(probe_states)
    probs_flat = p_flat.predict_batch(probe_states)
    assert np.allclose(probs_quad.sum(axis=1), 1.0, atol=1e-5)
    assert not np.allclose(probs_quad, probs_flat, atol=1e-5)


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
    for pool in (
        "limp_trapper",
        "offtree_preflop",
        "offtree_postflop",
        "donk_multiway",
        "home_game_mix",
    ):
        res = evaluate_offtree_pool(
            hero, pool, num_deals=10, min_stack_bb=5.0, max_stack_bb=50.0, seed=7
        )
        assert res.hands_played == 60
        assert np.isfinite(res.mbb_per_hand) and np.isfinite(res.bb_seat_mbb)


def test_v7_reservoir_stratification_separates_preflop_spots_and_streets() -> None:
    import torch

    from deepcfr.features import encode_state
    from deepcfr.games.nlhe6max import apply_concrete_action, deal_hand, sample_random_hands
    from deepcfr.games.nlhe6max_state import BIG_BLIND, CALL_ACTION, FOLD_ACTION, RaiseAction
    from deepcfr.training_reservoirs import nlhe_infoset_bucket_v7

    rng = np.random.default_rng(123)
    short_deals = sample_random_hands(
        rng, 25, stack_mode="variable", min_stack_bb=5.0, max_stack_bb=15.0
    )
    assert all(
        5 * BIG_BLIND <= st <= 15 * BIG_BLIND for d in short_deals for st in d.initial_stacks
    )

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


def test_native_wrappers_handle_empty_inputs_and_reject_invalid_arguments() -> None:
    empty_scores = eval_7cards_native(np.empty((0, 7), dtype=np.int32))
    assert empty_scores.shape == (0,) and empty_scores.dtype == np.int32

    for bad_cards, pattern in [
        (np.zeros((1, 5), dtype=np.int32), r"shape \(N, 7\)"),
        (np.zeros((1, 7), dtype=np.float32), "integer dtype"),
        (np.array([[0, 1, 2, 3, 4, 5, 52]], dtype=np.int32), r"0\.\.51"),
    ]:
        with pytest.raises(ValueError, match=pattern):
            eval_7cards_native(bad_cards)

    for hole, board, pattern in [
        ((CardId(0), CardId(1)), [CardId(2), CardId(3)], "3, 4, or 5"),
        ((CardId(0), CardId(52)), [CardId(2), CardId(3), CardId(4)], r"0\.\.51"),
        ((CardId(0), CardId(0)), [CardId(2), CardId(3), CardId(4)], "distinct"),
    ]:
        with pytest.raises(ValueError, match=pattern):
            hand_strength_pct_native(hole, board)

    def uniform_infer(_feats: np.ndarray, masks: np.ndarray) -> np.ndarray:
        mf = masks.astype(np.float32)
        return mf / np.maximum(mf.sum(axis=1, keepdims=True), 1.0)

    adv, strat, counts = run_native_traversals(uniform_infer, num_traversals=0, batch_size=4)
    assert adv[0].shape == (0, NLHE_FEATURE_DIM) and strat[0].shape == (0, NLHE_FEATURE_DIM)
    assert counts == {"nodes_visited": 0, "adv_samples": 0, "strat_samples": 0}

    for kwargs, pattern in [
        ({"num_traversals": -1, "batch_size": 4}, "num_traversals"),
        ({"num_traversals": 1, "batch_size": 0}, "batch_size"),
        ({"num_traversals": 1, "batch_size": 1, "max_nodes_per_hand": 0}, "max_nodes_per_hand"),
        ({"num_traversals": 1, "batch_size": 1, "open_limp_pct": 101}, "open_limp_pct"),
        ({"num_traversals": 1, "batch_size": 1, "sizing_jitter_pct": -1}, "sizing_jitter_pct"),
        (
            {"num_traversals": 1, "batch_size": 1, "min_stack_bb": 50.0, "max_stack_bb": 10.0},
            "min_stack_bb",
        ),
    ]:
        with pytest.raises(ValueError, match=pattern):
            run_native_traversals(uniform_infer, **kwargs)

    with pytest.raises(ValueError, match="infer_fn returned shape"):
        run_native_traversals(
            lambda _f, m: np.zeros((m.shape[0], 2), dtype=np.float32),
            num_traversals=4,
            batch_size=4,
        )

    with pytest.raises(RuntimeError, match="native traversal failed"):
        run_native_traversals(uniform_infer, num_traversals=1, batch_size=1, min_stack_bb=1e-50)
    with pytest.raises(RuntimeError, match="native traversal failed"):
        stream_native_traversals(
            uniform_infer,
            lambda _a, _s: None,
            num_traversals=1,
            batch_size=1,
            min_stack_bb=1e-50,
        )


def test_native_loader_rejects_mismatched_params_abi(tmp_path, monkeypatch) -> None:
    import subprocess

    import deepcfr.native as native

    stub_cpp = tmp_path / "bad_abi.cpp"
    stub_so = tmp_path / "libbad_abi.so"
    stub_cpp.write_text(
        'extern "C" {\n'
        "void eval_7cards_c() {}\n"
        "float hand_strength_pct_c() { return 0.0f; }\n"
        "long long traversal_params_size_c() { return 1; }\n"
        "}\n"
    )
    subprocess.run(["g++", "-shared", "-fPIC", str(stub_cpp), "-o", str(stub_so)], check=True)
    monkeypatch.setattr(native, "_lib", None)
    monkeypatch.setenv("DEEPCFR_NATIVE_LIB", str(stub_so))
    with pytest.raises(RuntimeError, match="TraversalParams is 1 bytes"):
        native.get_native_lib()


def _fold_or_check(_features: np.ndarray, masks: np.ndarray) -> np.ndarray:
    return np.eye(masks.shape[1], dtype=np.float32)[masks.argmax(axis=1)]


def test_policy_rollouts_value_raises_but_train_only_reached_decisions() -> None:
    def check_wave(wave: tuple[np.ndarray, np.ndarray, np.ndarray]) -> None:
        _, masks, regrets = wave
        # Everyone folds up to the big blind. Every raise would take the blinds instead.
        assert len(regrets) == 5
        np.testing.assert_array_equal(regrets[:, 0], 0)
        np.testing.assert_allclose(regrets[:, 2:][masks[:, 2:]], 1.5)

    stream_policy_rollouts(_fold_or_check, check_wave, num_traversals=12, batch_size=6, seed=3)


def _call_or_open(_features: np.ndarray, masks: np.ndarray) -> np.ndarray:
    choices = np.where(masks[:, 1], 1, 2)
    return np.eye(masks.shape[1], dtype=np.float32)[choices]


def test_policy_rollouts_do_not_expand_deviations_into_training_decisions() -> None:
    def check_wave(wave: tuple[np.ndarray, np.ndarray, np.ndarray]) -> None:
        features, masks, regrets = wave
        streets = features[:, STREET_OFFSET : STREET_OFFSET + 4]
        np.testing.assert_array_equal(streets.sum(axis=0), [6, 6, 6, 6])
        np.testing.assert_array_equal(regrets[_call_or_open(features, masks).astype(bool)], 0)

    stats = stream_policy_rollouts(
        _call_or_open, check_wave, num_traversals=6, batch_size=6, seed=3
    )
    assert stats["adv_samples"] == 24


def test_defense_faces_one_rotating_challenger_even_across_short_batches() -> None:
    flops = []

    def collect(wave: tuple[np.ndarray, np.ndarray, np.ndarray]) -> None:
        features, _, _ = wave
        flops.extend(features[features[:, STREET_OFFSET + 1] == 1])

    stream_policy_rollouts(
        _call_or_open,
        collect,
        frozen=_fold_or_check,
        single_opponent=True,
        num_traversals=30,
        batch_size=3,
        seed=36,
    )
    active = np.array(flops)[:, SEAT_OFFSET + 2 : SEAT_OFFSET + 24 : 4]
    np.testing.assert_array_equal(active.sum(axis=1), np.full(30, 5))
    np.testing.assert_array_equal(active.sum(axis=0), [30, 24, 24, 24, 24, 24])


def test_attack_plays_its_own_actions_against_five_frozen_opponents() -> None:
    def check_wins(wave: tuple[np.ndarray, np.ndarray, np.ndarray]) -> None:
        features, masks, regrets = wave
        # Only the small blind can limp and check down against the big blind.
        streets = features[:, STREET_OFFSET : STREET_OFFSET + 4]
        np.testing.assert_array_equal(streets.sum(axis=0), [5, 1, 1, 1])
        np.testing.assert_array_equal(regrets[_call_or_open(features, masks).astype(bool)], 0)
        np.testing.assert_allclose(regrets[masks[:, 2] & ~masks[:, 1], 0], np.full(4, -1.5))

    stream_policy_rollouts(
        _call_or_open,
        check_wins,
        frozen=_fold_or_check,
        num_traversals=6,
        batch_size=6,
        seed=36,
    )


def test_frozen_policy_errors_propagate_to_the_trainer() -> None:
    def unavailable(_features: np.ndarray, _masks: np.ndarray) -> np.ndarray:
        raise RuntimeError("opponent failed")

    with pytest.raises(RuntimeError, match="opponent failed"):
        stream_policy_rollouts(
            _call_or_open,
            lambda _wave: None,
            frozen=unavailable,
            num_traversals=6,
            batch_size=6,
            seed=36,
        )


def _always_open(_features: np.ndarray, masks: np.ndarray) -> np.ndarray:
    choices = np.where(masks[:, 2], 2, 1)
    return np.eye(masks.shape[1], dtype=np.float32)[choices]


def test_policy_rollouts_report_mean_root_payoff_per_wave() -> None:
    sym_evs: list[float] = []
    stream_policy_rollouts(
        _fold_or_check,
        lambda _wave: None,
        num_traversals=12,
        batch_size=6,
        seed=3,
        on_wave_ev=sym_evs.append,
    )
    np.testing.assert_allclose(sym_evs, [0.0, 0.0], atol=1e-5)

    # Against 5 folding opponents, an opener wins 1.5 BB from LJ/HJ/CO/BTN, 1.0 BB from SB,
    # and 0.5 BB in BB -> (4 * 1.5 + 1.0 + 0.5) / 6 = 1.25 BB per traversal.
    asym_evs: list[float] = []
    stream_policy_rollouts(
        _always_open,
        lambda _wave: None,
        frozen=_fold_or_check,
        num_traversals=6,
        batch_size=6,
        seed=36,
        on_wave_ev=asym_evs.append,
    )
    np.testing.assert_allclose(asym_evs, [1.25], atol=1e-5)

    # Symmetrically, 5 folding defenders facing 1 rotating opener lose 1.25 / 5 = -0.25 BB each.
    def_evs: list[float] = []
    stream_policy_rollouts(
        _fold_or_check,
        lambda _wave: None,
        frozen=_always_open,
        single_opponent=True,
        num_traversals=30,
        batch_size=30,
        seed=36,
        on_wave_ev=def_evs.append,
    )
    np.testing.assert_allclose(def_evs, [-0.25], atol=1e-5)


def test_heads_up_rollouts_deal_btn_sb_vs_bb_and_match_analytical_payoffs() -> None:
    seen_pos, seen_live, flop_order = set(), set(), []

    def check_call(feats: np.ndarray, masks: np.ndarray) -> np.ndarray:
        pos = feats[:, POSITION_OFFSET : POSITION_OFFSET + 6].argmax(axis=1)
        seen_pos.update(pos.tolist())
        seen_live.update(np.round(feats[:, SCALAR_OFFSET + 8] * 6).astype(int).tolist())
        assert np.allclose(feats[:, V6_EXTRA_OFFSET + 5], 1.0)
        on_flop = feats[:, STREET_OFFSET + 1] > 0.5
        flop_order.extend(
            zip(pos[on_flop].tolist(), feats[on_flop, SCALAR_OFFSET + 11].tolist(), strict=True)
        )
        return np.eye(masks.shape[1], dtype=np.float32)[np.ones(len(masks), dtype=np.int32)]

    stream_policy_rollouts(
        check_call, lambda _w: None, num_traversals=4, batch_size=4, seed=11, hu_pct=100
    )
    assert seen_pos == {0, 2} and seen_live == {2}
    assert flop_order[0] == (2, 0.0) and (0, 1.0) in flop_order

    # In HU: BB wins 0.5 BB when BTN folds, BTN wins 1.0 BB when BB folds -> mean = 0.75 BB.
    hu_evs: list[float] = []
    stream_policy_rollouts(
        _always_open,
        lambda _w: None,
        frozen=_fold_or_check,
        single_opponent=True,
        num_traversals=40,
        batch_size=40,
        seed=7,
        hu_pct=100,
        on_wave_ev=hu_evs.append,
    )
    np.testing.assert_allclose(hu_evs, [0.75], atol=1e-5)

    root_live: set[int] = set()

    def record_root_live(f: np.ndarray, m: np.ndarray) -> np.ndarray:
        if not root_live:
            live = np.round(f[:, SCALAR_OFFSET + 8] * 6).astype(int)
            root_live.update(live.tolist())
            np.testing.assert_allclose(f[:, V6_EXTRA_OFFSET + 5], (6 - live) / 4.0)
        return _fold_or_check(f, m)

    stream_policy_rollouts(
        record_root_live, lambda _w: None, num_traversals=60, batch_size=60, seed=9, hu_pct=50
    )
    assert root_live == {2, 6}
    with pytest.raises(ValueError, match="hu_pct"):
        run_native_traversals(_fold_or_check, num_traversals=6, batch_size=6, hu_pct=101)
