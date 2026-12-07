"""Behavioral tests for SD-CFR distillation, warm-start, stopping hooks, and training state."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import ACT_ALL_IN, ACT_FOLD, NUM_ACTIONS
from deepcfr.games.nlhe6max import sample_random_hands
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import (
    ExactStateResume,
    NativeTraversal,
    NLHETrainConfig,
    PythonTraversal,
    WarmStartCheckpoint,
)
from deepcfr.policy import load_policy
from deepcfr.reservoir import ReservoirBuffer, StratifiedReservoirBuffer
from deepcfr.sdcfr_distill import compute_sdcfr_distill_targets, sdcfr_snapshot_iters
from deepcfr.train_state import (
    TRAIN_STATE_FILENAME,
    DistilledCheckpoints,
    RestoredTrainingState,
    StandardCheckpoints,
    StratifiedReservoir,
    UniformReservoir,
    atomic_torch_save,
    load_training_state,
    save_training_state,
)
from deepcfr.trainer_nlhe import train_deep_cfr_nlhe


def _base_cfg(
    *,
    iterations: int,
    storage: StratifiedReservoir | UniformReservoir,
    hidden_dim: int = 32,
    resume: ExactStateResume | WarmStartCheckpoint | None = None,
    warm_start_adv: bool = False,
    device: str = "cpu",
) -> NLHETrainConfig:
    return NLHETrainConfig(
        iterations=iterations,
        traversals_per_iter=6,
        traversal_batch_size=3,
        adv_train_steps=4,
        strat_train_steps=4,
        batch_size=16,
        hidden_dim=hidden_dim,
        card_embed_dim=8,
        num_blocks=1,
        adv_buffer_capacity=200,
        strat_buffer_capacity=200,
        max_nodes_per_hand=24,
        traversal=PythonTraversal(),
        storage=storage,
        resume=resume,
        warm_start_adv=warm_start_adv,
        seed=17,
        device=device,
        use_cuda_graph=False,
        use_amp=False,
    )


def test_config_and_checkpoint_specs_reject_invalid_values() -> None:
    for factory, pattern in [
        (lambda: NativeTraversal(open_limp_pct=101), "open_limp_pct"),
        (lambda: NativeTraversal(sizing_jitter_pct=-1), "sizing_jitter_pct"),
        (lambda: WarmStartCheckpoint(" ", 1), "invalid warm-start"),
        (lambda: WarmStartCheckpoint("ckpt.pt", -1), "invalid warm-start"),
        (lambda: ExactStateResume(" "), "non-empty path"),
        (lambda: StandardCheckpoints(" "), "out_dir"),
        (lambda: StandardCheckpoints("out", save_every=0), "save_every"),
        (lambda: StandardCheckpoints("out", save_state_every=-1), "save_state_every"),
        (lambda: DistilledCheckpoints(" "), "out_dir"),
        (lambda: DistilledCheckpoints("out", save_every=0), "save_every"),
        (lambda: DistilledCheckpoints("out", snapshot_every=0), "snapshot_every"),
        (lambda: DistilledCheckpoints("out", max_snapshots=1), "max_snapshots"),
        (lambda: DistilledCheckpoints("out", save_state_every=-1), "save_state_every"),
        (
            lambda: sdcfr_snapshot_iters(1, DistilledCheckpoints("out", snapshot_every=1)),
            "at least 2",
        ),
    ]:
        with pytest.raises(ValueError, match=pattern):
            factory()


def test_sdcfr_distillation_trains_resumes_and_handles_empty_buckets(tmp_path: Path) -> None:
    out_dir = tmp_path / "sdcfr"
    storage = StratifiedReservoir(
        checkpoints=DistilledCheckpoints(
            out_dir=str(out_dir),
            save_every=1,
            snapshot_every=1,
            max_snapshots=2,
            save_state_every=1,
        ),
        profile="v7",
    )
    seen: list[int] = []
    paused_policy, paused = train_deep_cfr_nlhe(
        _base_cfg(iterations=3, storage=storage),
        on_iter=lambda log: seen.append(int(log["iter"])),
        should_stop=lambda: len(seen) >= 2,
    )
    assert paused["stopped_early"] is True and paused["completed_iteration"] == 2
    assert not (out_dir / "ckpt_iter_0001_sdcfr.pt").exists()
    sdcfr_pol2, sdcfr_meta2 = load_policy(out_dir / "ckpt_iter_0002_sdcfr.pt", device="cpu")
    assert sdcfr_meta2.iteration == 2

    resumed_policy, resumed = train_deep_cfr_nlhe(
        _base_cfg(
            iterations=3,
            storage=storage,
            resume=ExactStateResume(str(out_dir / TRAIN_STATE_FILENAME)),
        )
    )
    assert resumed["stopped_early"] is False
    assert resumed["completed_iteration"] == 3 and len(resumed["iter_logs"]) == 3
    sdcfr_pol3, sdcfr_meta3 = load_policy(out_dir / "ckpt_iter_0003_sdcfr.pt", device="cpu")
    assert sdcfr_meta3.iteration == 3
    saved_state = torch.load(out_dir / TRAIN_STATE_FILENAME, map_location="cpu", weights_only=True)
    assert [w for w, _ in saved_state["adv_snapshots"]] == [4.0, 9.0]

    hands = sample_random_hands(np.random.default_rng(5), 4, stack_mode="variable")
    for pol in (paused_policy, resumed_policy, sdcfr_pol2, sdcfr_pol3):
        assert pol is not None
        probs = pol.predict_batch(hands)
        assert np.allclose(probs.sum(axis=1), 1.0, atol=1e-5)

    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    strat_buf = StratifiedReservoirBuffer(
        (4, 4),
        (0.5, 0.5),
        lambda x: torch.zeros(x.shape[0], dtype=torch.long),
        NLHE_FEATURE_DIM,
        NUM_ACTIONS,
        device=dev,
    )
    mask = torch.tensor([[True, True, False, False, False, False, False, False]] * 2, device=dev)
    strat_buf.add_batch(
        torch.zeros((2, NLHE_FEATURE_DIM), device=dev),
        mask,
        torch.zeros((2, NUM_ACTIONS), device=dev),
        torch.ones(2, device=dev),
    )

    def make_net() -> NLHEDeepCFRNet:
        return NLHEDeepCFRNet(
            NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=32, card_embed_dim=8, num_blocks=1
        ).to(dev)

    def make_biased_sd(action_idx: int) -> dict[str, torch.Tensor]:
        net = make_net()
        with torch.no_grad():
            net.head.weight.zero_()
            net.head.bias.zero_()
            net.head.bias[action_idx] = 10.0
        return {k: v.detach().cpu().clone() for k, v in net.state_dict().items()}

    targets = compute_sdcfr_distill_targets(
        strat_buf,
        [(1.0, make_biased_sd(0)), (3.0, make_biased_sd(1))],
        make_net,
        dev,
        use_amp=(dev.type == "cuda"),
    )
    assert targets[1].shape == (0, NUM_ACTIONS)
    expected = torch.tensor([[0.25, 0.75, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]] * 2, device=dev)
    assert torch.allclose(targets[0], expected, atol=1e-4)


def test_warm_start_stop_hooks_and_uniform_state_roundtrip(tmp_path: Path) -> None:
    uni_dir = tmp_path / "uniform"
    uni_storage = UniformReservoir(
        checkpoints=StandardCheckpoints(out_dir=str(uni_dir), save_every=2, save_state_every=1)
    )
    pol_u, sum_u = train_deep_cfr_nlhe(
        _base_cfg(iterations=2, storage=uni_storage, warm_start_adv=True)
    )
    assert sum_u["completed_iteration"] == 2 and pol_u is not None

    raw_ckpt = torch.load(uni_dir / "latest.pt", map_location="cpu", weights_only=True)

    def write_biased_ckpt(name: str, action_idx: int) -> Path:
        adv_sd = {k: v.clone() for k, v in raw_ckpt["advantage_state_dict"].items()}
        adv_sd["head.weight"].zero_()
        adv_sd["head.bias"].zero_()
        adv_sd["head.bias"][action_idx] = 10.0
        path = tmp_path / name
        torch.save({**raw_ckpt, "advantage_state_dict": adv_sd}, path)
        return path

    ckpt_fold = write_biased_ckpt("warm_fold.pt", ACT_FOLD)
    ckpt_allin = write_biased_ckpt("warm_allin.pt", ACT_ALL_IN)
    fold_pol, fold_sum = train_deep_cfr_nlhe(
        _base_cfg(
            iterations=1,
            storage=UniformReservoir(),
            resume=WarmStartCheckpoint(str(ckpt_fold), warm_passes=0),
        )
    )
    allin_pol, allin_sum = train_deep_cfr_nlhe(
        _base_cfg(
            iterations=1,
            storage=UniformReservoir(),
            resume=WarmStartCheckpoint(str(ckpt_allin), warm_passes=0),
        )
    )
    ws1_pol, ws1_sum = train_deep_cfr_nlhe(
        _base_cfg(
            iterations=1,
            storage=UniformReservoir(),
            resume=WarmStartCheckpoint(str(ckpt_fold), warm_passes=1),
        )
    )
    assert fold_sum["total_traversals"] == 6 and allin_sum["total_traversals"] == 6
    assert ws1_sum["total_traversals"] == 12
    assert fold_pol is not None and allin_pol is not None and ws1_pol is not None
    hands = sample_random_hands(np.random.default_rng(9), 6, stack_mode="variable")
    fold_probs = fold_pol.predict_batch(hands)
    allin_probs = allin_pol.predict_batch(hands)
    assert float(fold_probs[:, ACT_FOLD].mean()) > float(allin_probs[:, ACT_FOLD].mean())
    assert np.allclose(ws1_pol.predict_batch(hands).sum(axis=1), 1.0, atol=1e-5)

    with pytest.raises(ValueError, match="does not match config"):
        train_deep_cfr_nlhe(
            _base_cfg(
                iterations=1,
                hidden_dim=64,
                storage=UniformReservoir(),
                resume=WarmStartCheckpoint(str(uni_dir / "latest.pt"), warm_passes=0),
            )
        )

    pol0, sum0 = train_deep_cfr_nlhe(
        _base_cfg(iterations=2, storage=UniformReservoir()), should_stop=lambda: True
    )
    assert pol0 is None and sum0["stopped_early"] is True and sum0["completed_iteration"] == 0

    seen_u: list[int] = []
    pol1, sum1 = train_deep_cfr_nlhe(
        _base_cfg(iterations=2, storage=UniformReservoir()),
        on_iter=lambda log: seen_u.append(int(log["iter"])),
        should_stop=lambda: bool(seen_u),
    )
    assert pol1 is None and sum1["stopped_early"] is True and sum1["completed_iteration"] == 1

    stop_dir = tmp_path / "stop_between_iters"
    stop_state = stop_dir / TRAIN_STATE_FILENAME
    elapsed_before_stop: list[float] = []

    def stop_after_periodic_save() -> bool:
        if not stop_state.exists():
            return False
        prev = torch.load(stop_state, map_location="cpu", weights_only=True)
        elapsed_before_stop.append(float(prev["prior_elapsed_sec"]))
        return True

    pol2, sum2 = train_deep_cfr_nlhe(
        _base_cfg(
            iterations=2,
            storage=UniformReservoir(
                checkpoints=StandardCheckpoints(str(stop_dir), save_every=2, save_state_every=1)
            ),
        ),
        should_stop=stop_after_periodic_save,
    )
    final_saved = torch.load(stop_state, map_location="cpu", weights_only=True)
    assert (
        pol2 is None
        and sum2["stopped_early"] is True
        and sum2["completed_iteration"] == 1
        and float(final_saved["prior_elapsed_sec"]) > elapsed_before_stop[0]
    )

    if torch.cuda.is_available():
        cuda_dev = torch.device("cuda")
        cuda_cfg = _base_cfg(iterations=1, storage=UniformReservoir(), device="cuda")
        net = NLHEDeepCFRNet(
            NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=32, card_embed_dim=8, num_blocks=1
        ).to(cuda_dev)
        b1 = ReservoirBuffer(4, NLHE_FEATURE_DIM, NUM_ACTIONS, device=cuda_dev)
        b2 = ReservoirBuffer(4, NLHE_FEATURE_DIM, NUM_ACTIONS, device=cuda_dev)
        rng = np.random.default_rng(1)
        cuda_state = tmp_path / "cuda_state.pt"
        save_training_state(
            cuda_state,
            cuda_cfg,
            net,
            b1,
            b2,
            RestoredTrainingState(0, 0, 0, 0.0, [], []),
            rng,
            cuda_dev,
        )
        expected_draw = torch.rand(4, device=cuda_dev)
        load_training_state(cuda_state, cuda_cfg, net, b1, b2, rng, cuda_dev)
        assert torch.equal(torch.rand(4, device=cuda_dev), expected_draw)


def test_atomic_save_cleanup_and_corrupt_training_state_validation(tmp_path: Path) -> None:
    fail_dir = tmp_path / "atomic_fail"
    with pytest.raises(AttributeError):
        atomic_torch_save({"bad": lambda: None}, fail_dir / "state.pt")
    assert list(fail_dir.iterdir()) == []

    run_dir = tmp_path / "state_run"
    cfg = _base_cfg(
        iterations=2,
        storage=UniformReservoir(
            checkpoints=StandardCheckpoints(out_dir=str(run_dir), save_every=1, save_state_every=1)
        ),
    )
    train_deep_cfr_nlhe(cfg)
    raw = torch.load(run_dir / TRAIN_STATE_FILENAME, map_location="cpu", weights_only=True)
    bad_shape_sd = {
        k: (torch.zeros(1) if i == 0 else v)
        for i, (k, v) in enumerate(raw["advantage_state_dict"].items())
    }
    bad_iter_logs = [{**raw["iter_logs"][0], "iter": 9}, *raw["iter_logs"][1:]]
    for name, patch, pattern in [
        ("version", {"version": 99}, "invalid or unsupported"),
        ("exceeds_iters", {"iteration": 9}, "exceeds configured iterations"),
        ("neg_nodes", {"total_nodes": -1}, "non-negative int"),
        ("storage_kind", {"storage_kind": "stratified"}, "architecture or storage"),
        ("bad_iter_row", {"iter_logs": bad_iter_logs}, "iter_logs"),
        ("bad_sd_shape", {"advantage_state_dict": bad_shape_sd}, "invalid shape"),
        ("half_strat", {"last_strat_iter": None}, "inconsistent"),
        ("zero_strat_iter", {"last_strat_iter": 0}, "out of range"),
        ("non_list_snaps", {"adv_snapshots": "bad"}, "must be a list"),
        ("bad_snap_entry", {"adv_snapshots": [(1.0,)]}, r"invalid adv_snapshots\[0\]"),
        (
            "zero_snap_w",
            {"adv_snapshots": [(0.0, raw["advantage_state_dict"])]},
            "must be positive",
        ),
        ("missing_rng", {"rng_numpy": None}, "missing RNG state"),
    ]:
        bad_path = tmp_path / f"bad_{name}.pt"
        torch.save({**raw, **patch}, bad_path)
        with pytest.raises(ValueError, match=pattern):
            train_deep_cfr_nlhe(
                _base_cfg(iterations=2, storage=cfg.storage, resume=ExactStateResume(str(bad_path)))
            )
