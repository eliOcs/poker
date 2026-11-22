"""Tests for NLHE features, networks, regret matching, and miniature 6-max Deep CFR training."""

import numpy as np
import torch

from deepcfr.evaluator import ScriptedAgent, opponent_styles_for
from deepcfr.features import NLHE_FEATURE_DIM, encode_state
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.games.nlhe6max import sample_random_hands
from deepcfr.networks import NLHEDeepCFRNet, masked_softmax, regret_matching
from deepcfr.reservoir import ReservoirBuffer
from deepcfr.trainer_nlhe import NLHETrainConfig, load_policy, train_deep_cfr_nlhe


def test_untrained_network_distributes_probability_uniformly_over_legal_actions() -> None:
    rng = np.random.default_rng(1)
    states = sample_random_hands(rng, 8, stack_mode="variable")
    feats = np.stack([encode_state(st) for st in states], axis=0)

    net = NLHEDeepCFRNet(NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=64, card_embed_dim=16, num_blocks=2)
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
        checkpoint_dir=str(tmp_path),
        save_every=2,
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
        buf = ReservoirBuffer(capacity=1, feature_dim=2, num_actions=2, device="cpu", feature_dtype=torch.float32)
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
