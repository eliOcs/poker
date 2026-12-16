"""Tests for NLHE features, networks, regret matching, and miniature 6-max Deep CFR training."""

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.features import (
    NLHE_FEATURE_DIM,
    V6_EXTRA_OFFSET,
    encode_state,
    encode_states_batch,
)
from deepcfr.games.abstraction import (
    ACT_CHECK_CALL,
    ACT_FOLD,
    ACT_RAISE_SMALL,
    NUM_ACTIONS,
    AbstractActionId,
)
from deepcfr.games.cards import CardId
from deepcfr.games.nlhe6max import apply_abstract_action, deal_hand, sample_random_hands
from deepcfr.games.nlhe6max_state import NLHEState
from deepcfr.networks import NLHEDeepCFRNet, masked_softmax, regret_matching, train_network
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import load_policy, save_checkpoint
from deepcfr.reservoir import ReservoirBuffer, StratifiedReservoirBuffer
from deepcfr.scripted_opponents import ScriptedAgent, opponent_styles_for
from deepcfr.trainer_nlhe import StandardCheckpoints, StratifiedReservoir, train_deep_cfr_nlhe
from deepcfr.training_reservoirs import nlhe_infoset_bucket_v8


def test_untrained_network_distributes_probability_uniformly_over_legal_actions() -> None:
    rng = np.random.default_rng(1)
    states = sample_random_hands(rng, 8, stack_mode="variable")
    feats = np.stack([encode_state(st) for st in states], axis=0)

    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2
    )
    out = net(torch.from_numpy(feats))

    masks = torch.tensor([st.legal_actions().mask() for st in states], dtype=torch.bool)
    expected_uniform = masks.to(torch.float32) / masks.sum(dim=-1, keepdim=True)
    probs = regret_matching(out, masks)
    assert torch.allclose(probs, expected_uniform, atol=1e-5)

    s_probs = masked_softmax(out, masks)
    assert torch.allclose(s_probs, expected_uniform, atol=1e-5)


def test_regret_matching_picks_highest_legal_advantage_when_all_negative() -> None:
    adv = torch.tensor([[-5.0, -2.0, -10.0, 100.0]])
    mask = torch.tensor([[True, True, True, False]])
    probs = regret_matching(adv, mask)
    assert torch.allclose(probs, torch.tensor([[0.0, 1.0, 0.0, 0.0]]))


def test_trained_checkpoint_reloads_and_produces_normalized_legal_probabilities(tmp_path) -> None:
    device = "cuda" if torch.cuda.is_available() else "cpu"
    cfg = NLHETrainConfig(
        iterations=2,
        traversals_per_iter=32,
        traversal_batch_size=16,
        adv_train_steps=15,
        strat_train_steps=20,
        batch_size=32,
        hidden_dim=64,
        card_embed_dim=16,
        num_blocks=2,
        adv_buffer_capacity=10_000,
        strat_buffer_capacity=10_000,
        storage=StratifiedReservoir(
            checkpoints=StandardCheckpoints(out_dir=str(tmp_path), save_every=2)
        ),
        device=device,
        use_cuda_graph=(device == "cuda"),
    )
    policy, summary = train_deep_cfr_nlhe(cfg)
    assert summary["total_traversals"] == 64
    ckpt_path = tmp_path / "latest.pt"
    assert ckpt_path.exists()

    reloaded, _ = load_policy(ckpt_path, device="cpu", mode="strategy")
    rng = np.random.default_rng(99)
    test_hands = sample_random_hands(rng, 4, stack_mode="variable")
    for pol in (policy, reloaded):
        probs = pol.predict_batch(test_hands)
        assert probs.shape == (4, NUM_ACTIONS)
        assert np.allclose(probs.sum(axis=1), 1.0, atol=1e-5)


def test_reservoir_batch_updates_preserve_uniform_retention() -> None:
    torch.manual_seed(0)
    mask1 = torch.tensor([[True, True]], dtype=torch.bool)
    mask2 = mask1.repeat(2, 1)
    first_feat = torch.tensor([[0.0, 0.0]])
    batch_feats = torch.tensor([[1.0, 0.0], [2.0, 0.0]])
    first_targ = torch.tensor([[0.5, 0.5]])
    batch_targs = torch.tensor([[0.2, 0.8], [0.9, 0.1]])
    first_w = torch.tensor([1.0])
    batch_w = torch.tensor([2.0, 3.0])

    counts = {0: 0, 1: 0, 2: 0}
    trials = 900
    for _ in range(trials):
        buf = ReservoirBuffer(
            capacity=1, feature_dim=2, num_actions=2, device="cpu", feature_dtype=torch.float32
        )
        buf.add_batch(first_feat, mask1, first_targ, first_w)
        buf.add_batch(batch_feats, mask2, batch_targs, batch_w)
        feats, _, _, _ = buf.sample(1)
        counts[int(feats[0, 0].item())] += 1

    for key, count in counts.items():
        freq = count / trials
        assert 0.26 <= freq <= 0.41, f"sample {key} retained at skewed rate {freq:.3f}"


def test_scripted_archetypes_produce_legal_actions() -> None:
    rng = np.random.default_rng(7)
    hands = sample_random_hands(rng, 4, stack_mode="variable")
    for name in ("random", "station", "nit", "maniac", "tag_rec", "mixed"):
        for style in set(opponent_styles_for(name)):
            actions = ScriptedAgent(style).act_batch(hands, rng)
            for st, act in zip(hands, actions, strict=True):
                mask = st.legal_actions().mask()
                assert mask[act]


def test_weighted_reservoir_preserves_unbiased_weighted_mean_and_evicts_early_samples() -> None:
    torch.manual_seed(7)
    cap = 200
    buf = ReservoirBuffer(capacity=cap, feature_dim=2, num_actions=2, device="cpu", weighted=True)
    mask = torch.ones((100, 2), dtype=torch.bool)

    true_num = 0.0
    true_den = 0.0
    for t in range(1, 21):
        val = float(t)
        w = float(t * t)
        feats = torch.full((100, 2), val)
        targs = torch.full((100, 2), val)
        wts = torch.full((100,), w)
        buf.add_batch(feats, mask, targs, wts)
        true_num += 100.0 * w * val
        true_den += 100.0 * w

    expected_mean = true_num / true_den
    _, _, sampled_targs, sampled_wts = buf.sample(4000)
    sampled_vals = sampled_targs[:, 0].to(torch.float64)
    sampled_w64 = sampled_wts.to(torch.float64)
    est_mean = float((sampled_vals * sampled_w64).sum().item() / sampled_w64.sum().item())
    assert abs(est_mean - expected_mean) < 0.6, (
        f"weighted mean {est_mean:.3f} drifted from {expected_mean:.3f}"
    )

    early_frac = float((sampled_vals <= 5.0).to(torch.float32).mean().item())
    late_frac = float((sampled_vals >= 16.0).to(torch.float32).mean().item())
    assert early_frac < 0.08, f"early noisy samples not evicted enough: {early_frac:.3f}"
    assert late_frac > 0.45, f"late high-weight samples under-represented: {late_frac:.3f}"


def test_normalized_advantage_training_scales_down_loss_and_preserves_legal_policy() -> None:
    base_kwargs = {
        "iterations": 2,
        "traversals_per_iter": 32,
        "traversal_batch_size": 16,
        "adv_train_steps": 15,
        "strat_train_steps": 15,
        "batch_size": 32,
        "hidden_dim": 64,
        "card_embed_dim": 16,
        "num_blocks": 2,
        "adv_buffer_capacity": 10_000,
        "strat_buffer_capacity": 10_000,
        "seed": 13,
        "device": "cpu",
        "use_cuda_graph": False,
    }
    raw_policy, raw_summary = train_deep_cfr_nlhe(
        NLHETrainConfig(**base_kwargs, normalize_advantages=False)
    )
    norm_policy, norm_summary = train_deep_cfr_nlhe(
        NLHETrainConfig(**base_kwargs, normalize_advantages=True)
    )

    raw_loss = raw_summary["iter_logs"][-1]["adv_loss"]
    norm_loss = norm_summary["iter_logs"][-1]["adv_loss"]
    assert np.isfinite(norm_loss) and norm_loss < raw_loss * 0.1

    rng = np.random.default_rng(19)
    hands = sample_random_hands(rng, 6, stack_mode="variable")
    for pol in (raw_policy, norm_policy):
        probs = pol.predict_batch(hands)
        assert np.allclose(probs.sum(axis=1), 1.0, atol=1e-5)
        for st, row in zip(hands, probs, strict=True):
            mask = np.asarray(st.legal_actions().mask(), dtype=np.bool_)
            assert np.all(row[~mask] == 0.0)


def test_stratified_reservoir_balances_rare_buckets_and_preserves_per_bucket_mean() -> None:
    torch.manual_seed(21)
    buf = StratifiedReservoirBuffer(
        bucket_capacities=(200, 200),
        bucket_sample_weights=(0.5, 0.5),
        bucket_fn=lambda f: f[:, 0].to(torch.long),
        feature_dim=2,
        num_actions=2,
        device="cpu",
        weighted=True,
    )
    rare_mask = torch.ones((10, 2), dtype=torch.bool)
    common_mask = torch.ones((500, 2), dtype=torch.bool)
    for t in range(1, 11):
        w = float(t * t)
        buf.add_batch(
            torch.tensor([[0.0, float(t)]] * 10),
            rare_mask,
            torch.full((10, 2), float(t)),
            torch.full((10,), w),
        )
        buf.add_batch(
            torch.tensor([[1.0, float(t)]] * 500),
            common_mask,
            torch.full((500, 2), float(t * 10)),
            torch.full((500,), w),
        )

    feats, _, targs, wts = buf.sample(2000)
    is_rare = feats[:, 0] < 0.5
    assert int(is_rare.sum().item()) == 1000
    assert int((~is_rare).sum().item()) == 1000

    expected_t = sum((t * t) * t for t in range(1, 11)) / sum(t * t for t in range(1, 11))
    rare_mean = float((targs[is_rare, 0] * wts[is_rare]).sum().item() / wts[is_rare].sum().item())
    common_mean = float(
        (targs[~is_rare, 0] * wts[~is_rare]).sum().item() / wts[~is_rare].sum().item()
    )
    assert abs(rare_mean - expected_t) < 0.5
    assert abs(common_mean - expected_t * 10.0) < 5.0


def _play_actions(state: NLHEState, actions: list[AbstractActionId]) -> NLHEState:
    cur = state.clone()
    for act in actions:
        cur = apply_abstract_action(cur, act, in_place=False)
    return cur


def test_v8_stratification_routes_multiway_postflop_to_dedicated_bucket() -> None:
    root = sample_random_hands(np.random.default_rng(11), 1, stack_mode="fixed")[0]
    pf_unopened = root
    pf_other_vs_rfi = _play_actions(root, [ACT_RAISE_SMALL])
    pf_bb_vs_rfi = _play_actions(
        root,
        [ACT_RAISE_SMALL, ACT_FOLD, ACT_FOLD, ACT_FOLD, ACT_FOLD],
    )
    pf_3bet = _play_actions(root, [ACT_RAISE_SMALL, ACT_RAISE_SMALL])

    hu_flop = _play_actions(pf_bb_vs_rfi, [ACT_CHECK_CALL])
    hu_turn = _play_actions(hu_flop, [ACT_CHECK_CALL, ACT_CHECK_CALL])
    hu_river = _play_actions(hu_turn, [ACT_CHECK_CALL, ACT_CHECK_CALL])

    mw_flop = _play_actions(
        root,
        [ACT_RAISE_SMALL, ACT_CHECK_CALL, ACT_FOLD, ACT_FOLD, ACT_FOLD, ACT_CHECK_CALL],
    )
    mw_turn = _play_actions(mw_flop, [ACT_CHECK_CALL, ACT_CHECK_CALL, ACT_CHECK_CALL])
    mw_river = _play_actions(mw_turn, [ACT_CHECK_CALL, ACT_CHECK_CALL, ACT_CHECK_CALL])

    states = [
        pf_unopened,
        pf_bb_vs_rfi,
        pf_other_vs_rfi,
        pf_3bet,
        hu_flop,
        hu_turn,
        hu_river,
        mw_flop,
        mw_turn,
        mw_river,
    ]
    feats = torch.from_numpy(np.stack([encode_state(st) for st in states], axis=0)).to(
        torch.float16
    )
    buckets = nlhe_infoset_bucket_v8(feats).tolist()
    assert len(set(buckets[:7])) == 7
    assert buckets[7] == buckets[8] == buckets[9]
    assert buckets[7] not in set(buckets[:7])


def test_v8_stratified_profile_trains_end_to_end() -> None:
    cfg = NLHETrainConfig(
        iterations=2,
        traversals_per_iter=24,
        traversal_batch_size=12,
        adv_train_steps=10,
        strat_train_steps=10,
        batch_size=32,
        hidden_dim=64,
        card_embed_dim=16,
        num_blocks=2,
        adv_buffer_capacity=10_000,
        strat_buffer_capacity=10_000,
        storage=StratifiedReservoir(profile="v8"),
        seed=31,
        device="cpu",
        use_cuda_graph=False,
    )
    policy, summary = train_deep_cfr_nlhe(cfg)
    assert summary["total_traversals"] == 48
    hands = sample_random_hands(np.random.default_rng(5), 4, stack_mode="variable")
    probs = policy.predict_batch(hands)
    assert np.allclose(probs.sum(axis=1), 1.0, atol=1e-5)


def test_encoder_network_and_checkpoint_reject_invalid_inputs(tmp_path: Path) -> None:
    rng = np.random.default_rng(9)
    seven_handed = sample_random_hands(rng, 1, num_seats=7, stack_mode="fixed")[0]
    with pytest.raises(ValueError, match="Unsupported table size"):
        encode_state(seven_handed)
    six_handed = sample_random_hands(rng, 1, stack_mode="fixed")[0]
    with pytest.raises(ValueError, match="Mismatched batch lengths"):
        encode_states_batch([six_handed], [])

    with pytest.raises(ValueError, match="at least one legal action"):
        regret_matching(torch.zeros((1, 2)), torch.zeros((1, 2), dtype=torch.bool))
    with pytest.raises(ValueError, match="non-finite"):
        regret_matching(torch.tensor([[float("nan"), 0.0]]), torch.tensor([[True, True]]))
    with pytest.raises(ValueError, match="at least one legal action"):
        masked_softmax(torch.zeros((1, 2)), torch.zeros((1, 2), dtype=torch.bool))

    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=32, card_embed_dim=8, num_blocks=1
    )
    buf = ReservoirBuffer(4, NLHE_FEATURE_DIM, NUM_ACTIONS, device="cpu")
    with pytest.raises(ValueError, match="empty ReservoirBuffer"):
        train_network(net, buf, steps=1, batch_size=2, use_cuda_graph=False, use_amp=False)
    buf.add_batch(
        torch.zeros((1, NLHE_FEATURE_DIM)),
        torch.zeros((1, NUM_ACTIONS), dtype=torch.bool),
        torch.zeros((1, NUM_ACTIONS)),
        torch.ones(1),
    )
    with pytest.raises(ValueError, match="steps must be positive"):
        train_network(net, buf, steps=0, batch_size=1, use_cuda_graph=False, use_amp=False)
    with pytest.raises(ValueError, match="no legal actions"):
        train_network(net, buf, steps=1, batch_size=1, use_cuda_graph=False, use_amp=False)

    valid_ckpt = tmp_path / "valid.pt"
    save_checkpoint(
        valid_ckpt, strategy_net=net, advantage_net=net, config=NLHETrainConfig(), iteration=1
    )
    base = torch.load(valid_ckpt, map_location="cpu", weights_only=True)
    nan_sd = {
        k: (torch.full_like(v, float("nan")) if i == 0 else v)
        for i, (k, v) in enumerate(base["strategy_state_dict"].items())
    }
    bad_payloads = [
        ([], "mapping"),
        ({**base, "version": 2}, "unsupported checkpoint version"),
        ({**base, "iteration": -1}, "iteration"),
        ({**base, "arch": None}, "missing arch"),
        ({**base, "arch": {**base["arch"], "hidden_dim": 0}}, "arch.hidden_dim"),
        ({**base, "arch": {**base["arch"], "feature_dim": 1}}, "feature_dim"),
        ({**base, "arch": {**base["arch"], "num_actions": 1}}, "num_actions"),
        ({**base, "strategy_state_dict": None}, "missing strategy_state_dict"),
        ({**base, "strategy_state_dict": nan_sd}, "non-finite"),
    ]
    for idx, (payload, pattern) in enumerate(bad_payloads):
        bad_path = tmp_path / f"bad_{idx}.pt"
        torch.save(payload, bad_path)
        with pytest.raises(ValueError, match=pattern):
            load_policy(bad_path, device="cpu", mode="strategy")


def test_dealt_table_size_feature_distinguishes_heads_up_from_folded_six_max() -> None:
    holes = [(CardId(2 * s), CardId(2 * s + 1)) for s in range(6)]
    board = (CardId(12), CardId(13), CardId(14), CardId(15), CardId(16))
    six_max = deal_hand(button=0, stacks=[10_000] * 6, hole=holes, board=board)
    for _ in range(4):
        six_max = apply_abstract_action(six_max, ACT_FOLD)
    four_handed = deal_hand(button=0, stacks=[10_000] * 4 + [0, 0], hole=holes, board=board)
    heads_up = deal_hand(button=0, stacks=[10_000, 0, 10_000, 0, 0, 0], hole=holes, board=board)
    assert encode_state(six_max)[V6_EXTRA_OFFSET + 5] == pytest.approx(0.0)
    assert encode_state(four_handed)[V6_EXTRA_OFFSET + 5] == pytest.approx(0.5)
    assert encode_state(heads_up)[V6_EXTRA_OFFSET + 5] == pytest.approx(1.0)


def test_expand_checkpoint_zero_pads_trailing_feature_without_altering_outputs(
    tmp_path: Path,
) -> None:
    torch.manual_seed(0)
    old_dim = NLHE_FEATURE_DIM - 1
    old_net = NLHEDeepCFRNet(old_dim, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1)
    src, dst = tmp_path / "old.pt", tmp_path / "new.pt"
    save_checkpoint(
        src, strategy_net=old_net, advantage_net=old_net, config=NLHETrainConfig(), iteration=9
    )
    orig_bytes = src.read_bytes()

    cli_main(["expand-checkpoint", "--checkpoint", str(src), "--out", str(dst)])
    assert src.read_bytes() == orig_bytes

    strat, meta = load_policy(dst, device="cpu", mode="strategy")
    adv, _ = load_policy(dst, device="cpu", mode="advantage")
    assert meta.feature_dim == NLHE_FEATURE_DIM and meta.iteration == 9
    assert float(strat.model.bet_fc1.weight[:, -1].detach().abs().max()) == 0.0
    assert float(adv.model.bet_fc1.weight[:, -1].detach().abs().max()) == 0.0

    holes = [(CardId(2 * s), CardId(2 * s + 1)) for s in range(6)]
    board = (CardId(12), CardId(13), CardId(14), CardId(15), CardId(16))
    hu = deal_hand(button=0, stacks=[10_000, 0, 10_000, 0, 0, 0], hole=holes, board=board)
    feat = encode_state(hu)
    with torch.no_grad():
        old_logits = old_net(torch.from_numpy(feat[:old_dim])[None, :])
        new_logits = strat.model(torch.from_numpy(feat)[None, :])
    torch.testing.assert_close(new_logits, old_logits)

    with pytest.raises(ValueError, match="separate output"):
        cli_main(["expand-checkpoint", "--checkpoint", str(src), "--out", str(src)])
    with pytest.raises(ValueError, match="cannot be expanded"):
        cli_main(["expand-checkpoint", "--checkpoint", str(dst), "--out", str(tmp_path / "x.pt")])

    base = torch.load(src, map_location="cpu", weights_only=True)
    bad_sd = {**base["strategy_state_dict"], "bet_fc1.weight": torch.zeros((16, 1))}
    for idx, (payload, pattern) in enumerate(
        [
            ([], "arch metadata"),
            ({**base, "advantage_state_dict": None}, "missing advantage_state_dict"),
            ({**base, "strategy_state_dict": bad_sd}, "bet_fc1.weight width"),
        ]
    ):
        bad = tmp_path / f"exp_bad_{idx}.pt"
        torch.save(payload, bad)
        with pytest.raises(ValueError, match=pattern):
            cli_main(
                ["expand-checkpoint", "--checkpoint", str(bad), "--out", str(tmp_path / "o.pt")]
            )
