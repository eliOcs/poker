"""Behavioral tests for lossless Deep CFR training state checkpointing and resumption."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
from pathlib import Path

import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.nlhe_train_config import (
    ExactStateResume,
    NativeTraversal,
    NLHETrainConfig,
    PythonTraversal,
)
from deepcfr.reservoir import ReservoirBuffer, StratifiedReservoirBuffer
from deepcfr.train_state import TRAIN_STATE_FILENAME
from deepcfr.trainer_nlhe import StandardCheckpoints, StratifiedReservoir, train_deep_cfr_nlhe


def _tiny_cfg(
    out_dir: Path,
    *,
    iterations: int = 4,
    resume: ExactStateResume | None = None,
    native: bool = False,
) -> NLHETrainConfig:
    return NLHETrainConfig(
        iterations=iterations,
        traversals_per_iter=6,
        traversal_batch_size=3,
        adv_train_steps=4,
        strat_train_steps=4,
        batch_size=16,
        hidden_dim=32,
        card_embed_dim=8,
        num_blocks=1,
        adv_buffer_capacity=500,
        strat_buffer_capacity=500,
        max_nodes_per_hand=24,
        traversal=NativeTraversal() if native else PythonTraversal(),
        storage=StratifiedReservoir(
            checkpoints=StandardCheckpoints(str(out_dir), save_every=2, save_state_every=2),
            profile="v7",
        ),
        resume=resume,
        seed=123,
        device="cpu",
        use_cuda_graph=False,
        use_amp=False,
    )


def test_reservoir_buffers_round_trip_behavior_and_reject_invalid_state() -> None:
    torch.manual_seed(7)
    buf = ReservoirBuffer(capacity=8, feature_dim=4, num_actions=3, weighted=True)
    for step in range(3):
        buf.add_batch(
            torch.randn(5, 4),
            torch.ones((5, 3), dtype=torch.bool),
            torch.randn(5, 3),
            torch.full((5,), float(step + 1) ** 2),
        )
    saved = buf.state_dict()
    restored = ReservoirBuffer(capacity=8, feature_dim=4, num_actions=3, weighted=True)
    restored.load_state_dict(saved)
    next_batch = (
        torch.randn(4, 4),
        torch.ones((4, 3), dtype=torch.bool),
        torch.randn(4, 3),
        torch.full((4,), 16.0),
    )
    torch.manual_seed(99)
    buf.add_batch(*next_batch)
    orig_sample = buf.sample(16)
    torch.manual_seed(99)
    restored.add_batch(*next_batch)
    for a, b in zip(orig_sample, restored.sample(16), strict=True):
        assert torch.equal(a, b)

    with pytest.raises(ValueError, match="metadata"):
        ReservoirBuffer(capacity=12, feature_dim=4, num_actions=3, weighted=True).load_state_dict(
            saved
        )
    overflow = {**saved, "targets": saved["targets"].to(torch.float64)}
    overflow["targets"][0, 0] = 1e300
    with pytest.raises(ValueError, match="non-finite"):
        ReservoirBuffer(capacity=8, feature_dim=4, num_actions=3, weighted=True).load_state_dict(
            overflow
        )

    strat = StratifiedReservoirBuffer(
        (6, 6), (0.5, 0.5), lambda x: (x[:, 0] > 0).to(torch.long), 4, 3, weighted=True
    )
    strat.add_batch(
        torch.randn(10, 4),
        torch.ones((10, 3), dtype=torch.bool),
        torch.randn(10, 3),
        torch.ones(10),
    )
    strat_saved = strat.state_dict()
    strat_restored = StratifiedReservoirBuffer(
        (6, 6), (0.5, 0.5), lambda x: (x[:, 0] > 0).to(torch.long), 4, 3, weighted=True
    )
    strat_restored.load_state_dict(strat_saved)
    assert strat_restored.size == strat.size
    with pytest.raises(ValueError, match="buckets"):
        StratifiedReservoirBuffer(
            (4, 4, 4),
            (1.0, 1.0, 1.0),
            lambda x: torch.zeros(x.shape[0], dtype=torch.long),
            4,
            3,
            weighted=True,
        ).load_state_dict(strat_saved)


@pytest.mark.parametrize("native", [False, True])
def test_stop_before_first_checkpoint_and_resume_matches_uninterrupted_run(
    tmp_path: Path, native: bool
) -> None:
    full_policy, full_summary = train_deep_cfr_nlhe(
        _tiny_cfg(tmp_path / "full", iterations=4, native=native)
    )
    assert full_policy is not None and not full_summary["stopped_early"]
    paused_dir, seen = tmp_path / "paused", []
    paused_policy, paused = train_deep_cfr_nlhe(
        _tiny_cfg(paused_dir, iterations=4, native=native),
        on_iter=lambda log: seen.append(int(log["iter"])),
        should_stop=lambda: len(seen) >= 1,
    )
    state_path = paused_dir / TRAIN_STATE_FILENAME
    assert (
        paused_policy is None
        and paused["stopped_early"] is True
        and paused["completed_iteration"] == 1
        and state_path.exists()
    )
    resumed_iters: list[int] = []
    resumed_policy, resumed = train_deep_cfr_nlhe(
        _tiny_cfg(
            paused_dir, iterations=4, resume=ExactStateResume(str(state_path)), native=native
        ),
        on_iter=lambda log: resumed_iters.append(int(log["iter"])),
    )
    assert (
        resumed_policy is not None
        and resumed_iters == [2, 3, 4]
        and not resumed["stopped_early"]
        and resumed["total_traversals"] == full_summary["total_traversals"]
    )
    for name, full_tensor in full_policy.model.state_dict().items():
        assert torch.equal(resumed_policy.model.state_dict()[name], full_tensor), (
            f"mismatch in {name}"
        )


def test_cli_sigterm_graceful_stop_auto_resume_and_validation(tmp_path: Path) -> None:
    run_dir = tmp_path / "cli_run"
    base_args = [
        "train",
        "--out-dir",
        str(run_dir),
        "--no-native",
        "--device",
        "cpu",
        "--no-amp",
        "--no-cuda-graph",
        "--reservoir-strat",
        "v7",
        "--traversals",
        "6",
        "--traversal-batch",
        "3",
        "--adv-steps",
        "4",
        "--strat-steps",
        "4",
        "--batch-size",
        "16",
        "--hidden-dim",
        "32",
        "--card-embed-dim",
        "8",
        "--num-blocks",
        "1",
        "--buf-cap",
        "500",
        "--max-nodes",
        "24",
        "--save-every",
        "4",
    ]

    child_code = (
        "import contextlib, io, os, signal, sys; from deepcfr.cli import main\n"
        "class S(io.StringIO):\n"
        "    sent = False\n"
        "    def write(self, t):\n"
        "        n = super().write(t)\n"
        "        if not self.sent and 'iter ' in self.getvalue():\n"
        "            self.sent = True\n"
        "            os.kill(os.getpid(), signal.SIGTERM)\n"
        "            os.kill(os.getpid(), signal.SIGINT)\n"
        "        return n\n"
        "with contextlib.redirect_stdout(S()): main(sys.argv[1:])\n"
    )
    src_dir = str(Path(__file__).resolve().parents[1] / "src")
    child_env = {
        **os.environ,
        "PYTHONPATH": f"{src_dir}{os.pathsep}{os.environ['PYTHONPATH']}"
        if os.environ.get("PYTHONPATH")
        else src_dir,
    }
    res = subprocess.run(
        [sys.executable, "-c", child_code, *base_args, "--iters", "4"],
        capture_output=True,
        text=True,
        timeout=60,
        env=child_env,
    )
    assert res.returncode == 128 + signal.SIGTERM, res.stderr
    paused = json.loads((run_dir / "summary.json").read_text())
    assert (
        paused["stopped_early"] is True
        and paused["completed_iteration"] == 1
        and (run_dir / TRAIN_STATE_FILENAME).exists()
    )

    target_iters = 4
    cli_main([*base_args, "--iters", str(target_iters), "--auto-resume"])
    done = json.loads((run_dir / "summary.json").read_text())
    assert done["stopped_early"] is False and len(done["iter_logs"]) == target_iters

    raw = torch.load(run_dir / TRAIN_STATE_FILENAME, map_location="cpu", weights_only=True)
    overflow_sd = {
        k: (v.to(torch.float64).fill_(1e300) if i == 0 else v)
        for i, (k, v) in enumerate(raw["advantage_state_dict"].items())
    }
    bad_loss_logs = [{**raw["iter_logs"][0], "adv_loss": float("nan")}, *raw["iter_logs"][1:]]
    orphan_sdcfr_logs = [
        {k: v for k, v in raw["iter_logs"][0].items() if k != "strat_loss"} | {"sdcfr_loss": 0.5},
        *raw["iter_logs"][1:],
    ]
    for name, key, val, pattern in [
        ("prior_elapsed_sec", "prior_elapsed_sec", None, "prior_elapsed_sec"),
        ("iter_logs_empty", "iter_logs", [], "iter_logs"),
        ("iter_logs_nan_loss", "iter_logs", bad_loss_logs, "adv_loss"),
        ("iter_logs_orphan_sdcfr", "iter_logs", orphan_sdcfr_logs, "sdcfr_loss without strat_loss"),
        ("adv_snapshots", "adv_snapshots", [(1.0, {"bad": torch.zeros(1)})], "adv_snapshots"),
        ("advantage_state_dict", "advantage_state_dict", overflow_sd, "non-finite"),
        ("rng_torch_cuda", "rng_torch_cuda", torch.zeros(4, dtype=torch.uint8), "device RNG"),
    ]:
        corrupt = tmp_path / f"corrupt_{name}.pt"
        torch.save({**raw, key: val}, corrupt)
        with pytest.raises(ValueError, match=pattern):
            train_deep_cfr_nlhe(
                _tiny_cfg(run_dir, iterations=target_iters, resume=ExactStateResume(str(corrupt)))
            )

    with pytest.raises(ValueError, match="mutually exclusive"):
        cli_main(["train", "--out-dir", str(run_dir), "--auto-resume", "--resume-from", "a.pt"])
    with pytest.raises(ValueError, match="require --out-dir"):
        cli_main(["train", "--out-dir", "", "--save-state-every", "5"])
