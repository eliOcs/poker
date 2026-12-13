"""Behavioral tests for Deep CFR CLI argument parsers, training flags, and subcommands."""

from __future__ import annotations

import argparse
import json
import math
import os
import stat
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.cli_args import (
    non_negative_float,
    non_negative_int,
    parse_offtree_pools_arg,
    parse_opponents_arg,
    parse_torch_device,
    percent_int,
    positive_float,
    positive_int,
    prob_cutoff_float,
    stack_bb_float,
    unit_interval_float,
)
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import ACT_FOLD, NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import load_policy, save_checkpoint
from deepcfr.train_state import TRAIN_STATE_FILENAME

_RANGES_PATH = Path(__file__).resolve().parents[2] / "src" / "backend" / "learn-ranges.json"

_TINY_TRAIN_BASE = [
    "train",
    "--no-native",
    "--device",
    "cpu",
    "--no-amp",
    "--no-cuda-graph",
    "--traversals",
    "2",
    "--traversal-batch",
    "2",
    "--adv-steps",
    "2",
    "--strat-steps",
    "2",
    "--batch-size",
    "8",
    "--hidden-dim",
    "16",
    "--card-embed-dim",
    "4",
    "--num-blocks",
    "1",
    "--buf-cap",
    "64",
    "--max-nodes",
    "12",
]


def _write_always_fold_ckpt(path: Path) -> Path:
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=16, card_embed_dim=4, num_blocks=1
    )
    with torch.no_grad():
        net.head.weight.zero_()
        net.head.bias.zero_()
        net.head.bias[ACT_FOLD] = 20.0
    save_checkpoint(
        path, strategy_net=net, advantage_net=net, config=NLHETrainConfig(iterations=1), iteration=1
    )
    return path


def test_cli_arg_parsers_validate_bounds_and_cuda_availability() -> None:
    assert stack_bb_float("100.5") == 100.5
    assert positive_int("7") == 7
    assert non_negative_int("0") == 0
    assert percent_int("25") == 25
    assert positive_float("0.5") == 0.5
    assert non_negative_float("0.0") == 0.0
    assert unit_interval_float("1.0") == 1.0
    assert parse_torch_device("cpu") == torch.device("cpu")
    assert parse_opponents_arg("random, , mixed") == ["random", "mixed"]
    assert parse_offtree_pools_arg("limp_trapper, , home_game_mix") == [
        "limp_trapper",
        "home_game_mix",
    ]
    assert prob_cutoff_float("0.12") == 0.12

    invalid_cases: list[tuple[Callable[[str], object], str, str]] = [
        (stack_bb_float, "0", "finite number"),
        (stack_bb_float, "nan", "finite number"),
        (stack_bb_float, "1e9", "finite number"),
        (positive_int, "0", "integer in 1"),
        (positive_int, str(1 << 31), "integer in 1"),
        (non_negative_int, "-1", "non-negative integer"),
        (percent_int, "-1", "0..100"),
        (percent_int, "101", "0..100"),
        (positive_float, "0", "positive finite"),
        (positive_float, "inf", "positive finite"),
        (non_negative_float, "-0.1", "non-negative finite"),
        (non_negative_float, "nan", "non-negative finite"),
        (unit_interval_float, "0", r"\(0, 1\]"),
        (unit_interval_float, "1.5", r"\(0, 1\]"),
        (parse_torch_device, "bogus:0", "invalid device"),
        (parse_opponents_arg, "shark", "Unknown opponent archetype"),
        (parse_offtree_pools_arg, "shark", "Unknown off-tree opponent pool"),
        (prob_cutoff_float, "-0.1", r"\[0, 1\]"),
        (prob_cutoff_float, "1.5", r"\[0, 1\]"),
    ]
    for parser_fn, raw, pattern in invalid_cases:
        with pytest.raises(argparse.ArgumentTypeError, match=pattern):
            parser_fn(raw)

    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "deepcfr.cli",
            "vs-ckpt",
            "--a",
            "a.pt",
            "--b",
            "b.pt",
            "--device",
            "cuda",
        ],
        capture_output=True,
        text=True,
        env={**os.environ, "CUDA_VISIBLE_DEVICES": ""},
        timeout=30,
    )
    assert proc.returncode == 2
    assert "argument --device: CUDA device requested but CUDA is not available" in proc.stderr


def test_cli_train_flag_validation_and_storage_resume_modes(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    err_dir = str(tmp_path / "err")
    for extra, pattern in [
        (["--adv-weight-power", "500", "--iters", "10"], "overflows float32"),
        (["--min-stack-bb", "50", "--max-stack-bb", "20"], "must be <= --max-stack-bb"),
        (["--sizing-jitter-pct", "5"], "require native traversal"),
        (["--no-stratified-reservoir", "--reservoir-strat", "v7"], "cannot be combined"),
        (["--sdcfr-snapshot-every", "1", "--no-stratified-reservoir"], "requires stratified"),
    ]:
        with pytest.raises(ValueError, match=pattern):
            cli_main([*_TINY_TRAIN_BASE, "--out-dir", err_dir, *extra])

    cli_main([*_TINY_TRAIN_BASE, "--no-stratified-reservoir", "--out-dir", "", "--iters", "1"])
    out_no_dir = capsys.readouterr().out
    assert "Training complete" in out_no_dir and "Saved checkpoints" not in out_no_dir

    fresh_dir = tmp_path / "fresh"
    cli_main(
        [
            *_TINY_TRAIN_BASE,
            "--out-dir",
            str(fresh_dir),
            "--auto-resume",
            "--iters",
            "1",
            "--save-every",
            "1",
            "--save-state-every",
            "1",
        ]
    )
    assert "[resume]" not in capsys.readouterr().out
    assert json.loads((fresh_dir / "summary.json").read_text())["completed_iteration"] == 1

    cli_main(
        [
            *_TINY_TRAIN_BASE,
            "--out-dir",
            str(fresh_dir),
            "--resume-state",
            str(fresh_dir / TRAIN_STATE_FILENAME),
            "--iters",
            "2",
            "--save-every",
            "1",
        ]
    )
    capsys.readouterr()
    resumed = json.loads((fresh_dir / "summary.json").read_text())
    assert resumed["completed_iteration"] == 2 and len(resumed["iter_logs"]) == 2

    cli_main(
        [
            *_TINY_TRAIN_BASE,
            "--out-dir",
            "",
            "--resume-from",
            str(fresh_dir / "latest.pt"),
            "--resume-warm-passes",
            "1",
            "--iters",
            "1",
        ]
    )
    assert "traversals=4" in capsys.readouterr().out

    sdcfr_dir = tmp_path / "sdcfr"
    cli_main(
        [
            *_TINY_TRAIN_BASE,
            "--out-dir",
            str(sdcfr_dir),
            "--iters",
            "2",
            "--save-every",
            "1",
            "--sdcfr-snapshot-every",
            "1",
            "--sdcfr-max-snapshots",
            "2",
        ]
    )
    capsys.readouterr()
    _sdcfr_pol, sdcfr_meta = load_policy(sdcfr_dir / "ckpt_iter_0002_sdcfr.pt", device="cpu")
    assert sdcfr_meta.iteration == 2
    sdcfr_loss = json.loads((sdcfr_dir / "summary.json").read_text())["iter_logs"][1]["sdcfr_loss"]
    assert isinstance(sdcfr_loss, float) and math.isfinite(sdcfr_loss)


def test_cli_leduc_verify_export_eval_and_h2h_subcommands(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ckpt = str(_write_always_fold_ckpt(tmp_path / "fold.pt"))
    ranges = str(_RANGES_PATH)
    missing = str(tmp_path / "does_not_exist.json")

    def run_cli(*parts: str) -> str:
        cli_main(list(parts))
        return capsys.readouterr().out

    lv_base = (
        "leduc-verify",
        "--cfr-iters",
        "50",
        "--deep-iters",
        "2",
        "--traversals",
        "8",
        "--adv-steps",
        "4",
        "--strat-steps",
        "4",
    )
    lv_cpu = run_cli(*lv_base, "--device", "cpu")
    assert "[GPU-CFR Eager]" in lv_cpu and "[Deep CFR Final]" in lv_cpu
    assert "[GPU-CFR CUDA Graph]" not in lv_cpu
    if torch.cuda.is_available():
        assert "[GPU-CFR CUDA Graph]" in run_cli(*lv_base, "--device", "cuda")

    dcp_path = tmp_path / "fold.dcp"
    assert "Exported" in run_cli("export", "--checkpoint", ckpt, "--out", str(dcp_path))
    assert dcp_path.read_bytes()[:8] == b"DEEPCFR1"

    ev_base = ("eval", "--blueprint", ckpt, "--device", "cpu")
    ev_full = run_cli(
        *ev_base,
        "--opponents",
        "station",
        "--deals",
        "2",
        "--lbr-deals",
        "1",
        "--stack-mode",
        "fixed",
        "--verbose",
        "--ranges-json",
        ranges,
    )
    assert "vs station" in ev_full and "-250.0" in ev_full and "multiway_lbr" in ev_full
    assert (
        "Acevedo MPT 100bb preflop (13 spots): mean_L1=0.659" in ev_full
        and "LJ              :" in ev_full
    )

    ev_min = run_cli(
        *ev_base, "--opponents", "station", "--deals", "1", "--lbr-deals", "0", "--ranges-json", ""
    )
    assert "multiway_lbr" not in ev_min and "Acevedo" not in ev_min

    ev_quiet = run_cli(
        *ev_base,
        "--opponents",
        "station",
        "--deals",
        "1",
        "--lbr-deals",
        "0",
        "--ranges-json",
        ranges,
    )
    assert "mean_L1=0.659" in ev_quiet and "LJ              :" not in ev_quiet

    with pytest.raises(FileNotFoundError, match="ranges JSON not found"):
        run_cli(
            *ev_base,
            "--opponents",
            "",
            "--deals",
            "1",
            "--lbr-deals",
            "0",
            "--ranges-json",
            missing,
        )

    eo_base = ("eval-offtree", "--blueprint", ckpt, "--device", "cpu")
    with pytest.raises(ValueError, match=r"Expected 2\.0"):
        run_cli(*eo_base, "--min-stack-bb", "1.0")

    report_path = tmp_path / "offtree.json"
    eo_full = run_cli(
        *eo_base,
        "--pools",
        "concrete_station",
        "--deals",
        "1",
        "--short-stack-deals",
        "1",
        "--h2h-deals",
        "1",
        "--verbose",
        "--baseline",
        ckpt,
        "--ranges-json",
        ranges,
        "--out-json",
        str(report_path),
    )
    assert "Saved JSON report" in eo_full and "LJ              :" in eo_full
    report = json.loads(report_path.read_text())
    assert set(report["pools"]) == {"concrete_station", "home_game_short_5_15"}
    assert set(report["h2h"]) == {"fixed_100bb", "var_20_200bb", "short_5_15bb"}
    assert report["h2h"]["fixed_100bb"]["avg_mbb"] == pytest.approx(0.0)
    assert report["h2h"]["fixed_100bb"]["ci95_mbb_1v5"] == 0.0
    assert report["acevedo"]["mean_l1"] == pytest.approx(0.65919373, abs=1e-6)

    eo_quiet = run_cli(
        *eo_base,
        "--pools",
        "concrete_station",
        "--deals",
        "1",
        "--short-stack-deals",
        "0",
        "--h2h-deals",
        "0",
        "--baseline",
        ckpt,
        "--ranges-json",
        ranges,
    )
    assert "mean_L1=0.659" in eo_quiet and "LJ              :" not in eo_quiet
    assert "var 5-15bb" not in eo_quiet and "fixed_100bb" not in eo_quiet
    assert "var_20_200bb" not in eo_quiet and "short_5_15bb" not in eo_quiet

    eo_no_ranges = run_cli(
        *eo_base,
        "--pools",
        "concrete_station",
        "--deals",
        "1",
        "--short-stack-deals",
        "0",
        "--ranges-json",
        "",
    )
    assert "Acevedo" not in eo_no_ranges

    with pytest.raises(FileNotFoundError, match="ranges JSON not found"):
        run_cli(
            *eo_base,
            "--pools",
            "",
            "--deals",
            "1",
            "--short-stack-deals",
            "0",
            "--ranges-json",
            missing,
        )

    vc_out = run_cli("vs-ckpt", "--a", ckpt, "--b", ckpt, "--deals", "2", "--device", "cpu")
    assert "1 A vs 5 B" in vc_out and "1 B vs 5 A" in vc_out
    assert vc_out.count("+0.0 +/-    0.0 mbb/hand") == 2

    engine_wrapper = tmp_path / "engine.sh"
    engine_wrapper.write_text(f'#!/usr/bin/env bash\nexec "{sys.executable}" -m deepcfr.cli "$@"\n')
    engine_wrapper.chmod(engine_wrapper.stat().st_mode | stat.S_IXUSR)
    ve_base = (
        "vs-engine",
        "--blueprint",
        ckpt,
        "--engine-bin",
        str(engine_wrapper),
        "--engine-blueprint",
        ckpt,
        "--deals",
        "1",
        "--device",
        "cpu",
    )

    ve_plain = run_cli(*ve_base)
    assert ve_plain.count("+0.0 +/-    0.0 mbb/hand") == 2
    assert "apples-to-apples baseline" not in ve_plain

    ve_no_pre = run_cli(*ve_base, "--baseline-engine", "--ranges-json", "")
    assert "noregrets vs station" in ve_no_pre and "-250.0" in ve_no_pre
    assert "noregrets Acevedo" not in ve_no_pre

    ve_with_pre = run_cli(*ve_base, "--baseline-engine", "--ranges-json", ranges)
    assert "noregrets Acevedo MPT 100bb preflop (13 spots): mean_L1=0.659" in ve_with_pre

    with pytest.raises(FileNotFoundError, match="ranges JSON not found"):
        run_cli(*ve_base, "--baseline-engine", "--ranges-json", missing)
