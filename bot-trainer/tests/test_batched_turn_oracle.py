"""Tests for board-amortized batched GPU Turn-End PBS oracle and CLI wiring."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    TURN_COMBOS,
    extract_turn_board_features,
    generate_turn_pbs_dataset_batched,
    solve_turn_end_batch,
    solve_turn_end_pbs,
    train_turn_cfv_model,
)
from deepcfr.pbs.turn_oracle import sample_diverse_range


def test_turn_end_batch_matches_single_oracle(monkeypatch: pytest.MonkeyPatch) -> None:
    rng, b4 = np.random.default_rng(7), np.array([0, 17, 34, 49], dtype=np.int32)
    _, cl = extract_turn_board_features(b4)
    r0 = torch.from_numpy(np.stack([sample_diverse_range(rng, cl) for _ in range(3)]))
    r1 = torch.from_numpy(np.stack([sample_diverse_range(rng, cl) for _ in range(3)]))
    sprs = np.array([0.0, 1.5, 4.0], dtype=np.float32)
    refs = [
        solve_turn_end_pbs(b4, float(s), r0[i], r1[i], iters=6, max_raises=1)
        for i, s in enumerate(sprs)
    ]
    cache = {}
    sols = solve_turn_end_batch(b4, sprs, r0, r1, iters=6, max_raises=1, step_cache=cache)
    for sol, ref in zip(sols, refs, strict=True):
        assert torch.allclose(sol.cfv_p0, ref.cfv_p0, atol=1e-4)
        assert torch.allclose(sol.cfv_p1, ref.cfv_p1, atol=1e-4)

    monkeypatch.setattr(torch, "compile", lambda fn: fn)
    s_hit = solve_turn_end_batch(
        b4, sprs[1:], r0[1:], r1[1:], iters=6, max_raises=1, step_cache=cache
    )
    s_ai = solve_turn_end_batch(b4, sprs[:1], r0[:1], r1[:1], iters=2)
    s_c = solve_turn_end_batch(
        b4, sprs[1:], r0[1:], r1[1:], iters=6, max_raises=1, compile_step=True
    )
    for idx, (sh, sc) in enumerate(zip(s_hit, s_c, strict=True), start=1):
        assert torch.allclose(sh.cfv_p0, refs[idx].cfv_p0, atol=1e-4)
        assert torch.allclose(sc.cfv_p0, refs[idx].cfv_p0, atol=1e-4)
    assert torch.allclose(s_ai[0].cfv_p0, refs[0].cfv_p0, atol=1e-4)

    s16 = solve_turn_end_batch(
        b4, sprs[1:], r0[1:], r1[1:], iters=6, max_raises=1, eval_dtype=torch.float16
    )
    for idx, (sol, ref) in enumerate(zip(s16, refs[1:], strict=True), start=1):
        assert torch.isfinite(sol.cfv_p0).all() and torch.isfinite(sol.cfv_p1).all()
        assert float((r0[idx] * (sol.cfv_p0 - ref.cfv_p0).abs()).sum()) < 5e-3
        assert float((r1[idx] * (sol.cfv_p1 - ref.cfv_p1).abs()).sum()) < 5e-3
        assert float((sol.cfv_p0 - ref.cfv_p0).abs().mean()) < 1e-2
        assert float((sol.cfv_p1 - ref.cfv_p1).abs().mean()) < 1e-2


def test_batched_turn_cli_and_validation(tmp_path: Path) -> None:
    ds_path = tmp_path / "turn_cli.npz"
    cli_main(
        [
            "generate-turn-pbs",
            "--out",
            str(ds_path),
            "--samples",
            "5",
            "--spots-per-board",
            "2",
            "--iters",
            "2",
            "--all-in-frac",
            "0.2",
            "--device",
            "cpu",
        ]
    )
    spr_loaded = np.load(ds_path)["spr"]
    assert spr_loaded.shape == (5,) and int(np.sum(spr_loaded == 0.0)) == 1
    res = train_turn_cfv_model(
        ds_path, tmp_path / "out", epochs=2, batch_size=4, compact_hidden=16, emb_dim=8
    )
    assert res.bin_path.exists()

    b4 = np.array([0, 4, 8, 12], dtype=np.int32)
    with pytest.raises(ValueError):
        solve_turn_end_batch(
            b4, np.array([-1.0]), torch.ones(1, TURN_COMBOS), torch.ones(1, TURN_COMBOS)
        )
    with pytest.raises(ValueError):
        generate_turn_pbs_dataset_batched(tmp_path / "bad.npz", num_samples=0)
