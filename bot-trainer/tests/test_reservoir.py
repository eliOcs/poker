"""Behavioral tests for reservoir buffers, stratification, and batched traversal boundaries."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from deepcfr.batched_traversal import run_batched_external_traversals
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.reservoir import ReservoirBuffer, StratifiedReservoirBuffer
from deepcfr.training_reservoirs import ingest_traversal_samples, make_stratified_reservoir


def test_weighted_reservoir_single_slot_rescaling_and_empty_batches() -> None:
    torch.manual_seed(0)
    single = ReservoirBuffer(1, feature_dim=2, num_actions=2, weighted=True)
    single.add_batch(
        torch.empty((0, 2)),
        torch.empty((0, 2), dtype=torch.bool),
        torch.empty((0, 2)),
        torch.empty((0,)),
    )
    assert single.size == 0

    single.add_batch(
        torch.tensor([[1.0, 0.0]]),
        torch.tensor([[True, True]]),
        torch.tensor([[1.0, 0.0]]),
        torch.tensor([1.0]),
    )
    single.add_batch(
        torch.tensor([[2.0, 0.0], [3.0, 0.0]]),
        torch.tensor([[True, True], [True, True]]),
        torch.tensor([[2.0, 0.0], [3.0, 0.0]]),
        torch.tensor([1000.0, 1000.0]),
    )
    assert single.size == 1 and single.total_seen == 3
    kept_val = float(single.sample(1)[0][0, 0].item())
    assert kept_val in (2.0, 3.0)
    single.add_batch(
        torch.tensor([[9.0, 0.0]]),
        torch.tensor([[True, True]]),
        torch.tensor([[9.0, 0.0]]),
        torch.tensor([1e-9]),
    )
    assert single.size == 1 and single.total_seen == 4
    assert float(single.sample(1)[0][0, 0].item()) == kept_val

    scaled = ReservoirBuffer(4, feature_dim=2, num_actions=2, weighted=True)
    for _ in range(2):
        scaled.add_batch(
            torch.ones((4, 2)),
            torch.ones((4, 2), dtype=torch.bool),
            torch.ones((4, 2)),
            torch.full((4,), 1e5),
        )
    assert scaled.size == 4 and scaled.total_seen == 8
    _, _, _, sampled_w = scaled.sample(256)
    assert torch.allclose(sampled_w, torch.ones_like(sampled_w), atol=1e-5)

    torch.manual_seed(1)
    uniform = ReservoirBuffer(2, feature_dim=2, num_actions=2, weighted=False)
    uniform.add_batch(
        torch.arange(6, dtype=torch.float32).reshape(3, 2),
        torch.ones((3, 2), dtype=torch.bool),
        torch.ones((3, 2)),
        torch.ones((3,)),
    )
    assert uniform.size == 2 and uniform.total_seen == 3
    sampled_rows = {int(v) for v in uniform.sample(64)[0][:, 0].tolist()}
    assert sampled_rows == {2, 4}

    strat = StratifiedReservoirBuffer(
        (2, 2), (0.5, 0.5), lambda x: torch.zeros(x.shape[0], dtype=torch.long), 2, 2
    )
    strat.add_batch(
        torch.empty((0, 2)),
        torch.empty((0, 2), dtype=torch.bool),
        torch.empty((0, 2)),
        torch.empty((0,)),
    )
    assert strat.size == 0


def test_reservoir_buffers_reject_invalid_inputs_and_corrupt_state() -> None:
    with pytest.raises(ValueError, match="capacity must be positive"):
        ReservoirBuffer(0, 2, 2)

    buf = ReservoirBuffer(4, 2, 2, weighted=True)
    f = torch.ones((2, 2))
    m = torch.ones((2, 2), dtype=torch.bool)
    t = torch.ones((2, 2))
    w = torch.ones((2,))
    with pytest.raises(ValueError, match="chunk_size"):
        buf.add_batch(f, m, t, w, chunk_size=0)
    with pytest.raises(ValueError, match="Mismatched batch row counts"):
        buf.add_batch(f, m[:1], t, w)
    with pytest.raises(ValueError, match="strictly positive finite weights"):
        buf.add_batch(f, m, t, torch.tensor([1.0, 0.0]))

    buf.add_batch(f, m, t, w)
    saved = buf.state_dict()
    for bad_state, pattern in [
        ([], "kind='reservoir'"),
        ({**saved, "capacity": True}, "must be an int"),
        ({**saved, "size": 5}, "invalid reservoir size"),
        ({**saved, "weight_scale": 0.0}, "weight_scale"),
        ({**saved, "features": torch.zeros((1, 2))}, "Tensor with shape"),
        ({**saved, "legal_mask": torch.ones((2, 2), dtype=torch.float32)}, "dtype bool"),
    ]:
        with pytest.raises(ValueError, match=pattern):
            ReservoirBuffer(4, 2, 2, weighted=True).load_state_dict(bad_state)

    with pytest.raises(ValueError, match="non-empty and equal length"):
        StratifiedReservoirBuffer((2,), (0.5, 0.5), lambda x: x[:, 0].long(), 2, 2)
    with pytest.raises(ValueError, match="strictly positive"):
        StratifiedReservoirBuffer((2,), (0.0,), lambda x: x[:, 0].long(), 2, 2)

    empty_strat = StratifiedReservoirBuffer(
        (2, 2), (0.5, 0.5), lambda x: torch.zeros(x.shape[0], dtype=torch.long), 2, 2
    )
    with pytest.raises(ValueError, match="Mismatched batch row counts"):
        empty_strat.add_batch(f, m, t[:1], w)
    with pytest.raises(ValueError, match="empty StratifiedReservoirBuffer"):
        empty_strat.sample(2)
    with pytest.raises(ValueError, match="kind='stratified'"):
        empty_strat.load_state_dict({"kind": "other"})

    for bad_fn, pattern in [
        (lambda x: torch.zeros((x.shape[0], 1), dtype=torch.long), "1D tensor"),
        (lambda x: torch.zeros(x.shape[0], dtype=torch.float32), "integer bucket IDs"),
        (lambda x: torch.full((x.shape[0],), 2, dtype=torch.long), "out-of-range"),
    ]:
        bad_strat = StratifiedReservoirBuffer((2, 2), (0.5, 0.5), bad_fn, 2, 2)
        with pytest.raises(ValueError, match=pattern):
            bad_strat.add_batch(f, m, t, w)


def test_training_reservoirs_capacity_splitting_and_empty_ingestion() -> None:
    cfg = NLHETrainConfig(device="cpu")
    dev = torch.device("cpu")
    with pytest.raises(ValueError, match="capacity >="):
        make_stratified_reservoir(cfg, "v8", capacity=7, dev=dev)

    for cap, expected_caps in [
        (8, (1, 1, 1, 1, 1, 1, 1, 1)),
        (9, (1, 1, 1, 1, 1, 1, 2, 1)),
        (13, (2, 1, 1, 1, 3, 2, 2, 1)),
    ]:
        strat = make_stratified_reservoir(cfg, "v8", capacity=cap, dev=dev)
        assert tuple(b.capacity for b in strat.buckets) == expected_caps

    empty = (
        np.empty((0, NLHE_FEATURE_DIM), dtype=np.float32),
        np.empty((0, NUM_ACTIONS), dtype=np.bool_),
        np.empty((0, NUM_ACTIONS), dtype=np.float32),
    )
    adv_buf = ReservoirBuffer(4, NLHE_FEATURE_DIM, NUM_ACTIONS, device=dev)
    strat_buf = ReservoirBuffer(4, NLHE_FEATURE_DIM, NUM_ACTIONS, device=dev)
    ingest_traversal_samples(adv_buf, strat_buf, empty, empty, 1.0, 1.0, normalize_advantages=True)
    assert adv_buf.size == 0 and strat_buf.size == 0


def test_batched_traversal_empty_run_and_invalid_parameters() -> None:
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=32, card_embed_dim=8, num_blocks=1
    )
    rng = np.random.default_rng(3)
    dev = torch.device("cpu")
    adv, strat, counts = run_batched_external_traversals(
        net, num_traversals=0, batch_size=4, rng=rng, device=dev
    )
    assert adv[0].shape == (0, NLHE_FEATURE_DIM) and strat[1].shape == (0, NUM_ACTIONS)
    assert counts == {"nodes_visited": 0, "adv_samples": 0, "strat_samples": 0}

    for kwargs, pattern in [
        ({"num_traversals": -1, "batch_size": 4, "max_nodes_per_hand": 8}, "num_traversals"),
        ({"num_traversals": 1, "batch_size": 0, "max_nodes_per_hand": 8}, "batch_size"),
        ({"num_traversals": 1, "batch_size": 4, "max_nodes_per_hand": 0}, "max_nodes_per_hand"),
    ]:
        with pytest.raises(ValueError, match=pattern):
            run_batched_external_traversals(net, rng=rng, device=dev, **kwargs)


def test_v7_reservoir_stratification_separates_preflop_spots_and_streets() -> None:
    from deepcfr.features import encode_state
    from deepcfr.games.cards import CardId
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
