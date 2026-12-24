"""Behavioral tests for turn board features, 48-river oracle, and Turn-End PBS datasets."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.games.cards import parse_card
from deepcfr.pbs import (
    TURN_CLUSTERS,
    TURN_COMBOS,
    TURN_CTX_DIM,
    encode_spr_features,
    extract_turn_board_features,
    extract_turn_combo_features,
    generate_turn_pbs_dataset,
    solve_turn_end_pbs,
    turn_valid_opp_mass,
)
from deepcfr.pbs.turn_features import extract_street_combo_features


def _turn_idx(board4: np.ndarray, c_a: str, c_b: str) -> int:
    live = np.flatnonzero(~np.isin(np.arange(52), board4))
    a, b = parse_card(c_a), parse_card(c_b)
    lo, hi = (a, b) if a < b else (b, a)
    ti, tj = np.triu_indices(48, k=1)
    hits = np.flatnonzero(
        (ti == int(np.searchsorted(live, lo))) & (tj == int(np.searchsorted(live, hi)))
    )
    return int(hits[0])


def test_turn_features_clusters_and_valid_opp_mass() -> None:
    board = np.array([parse_card(c) for c in ("Ah", "Kh", "Qh", "2c")], dtype=np.int32)
    bf, cl = extract_turn_board_features(board)
    assert bf.shape == (8,) and TURN_CTX_DIM == 12
    assert float(bf[0]) == pytest.approx(0.75) and float(bf[7]) == pytest.approx(1.0)
    assert cl.shape == (TURN_COMBOS,) and int(cl.min()) >= 0 and int(cl.max()) < TURN_CLUSTERS
    assert int(cl[_turn_idx(board, "Jh", "Th")]) == 15 * 4 + 0
    assert int(cl[_turn_idx(board, "9h", "8d")] % 4) == 2

    paired_tt = np.array([parse_card(c) for c in ("7h", "7d", "5h", "5d")], dtype=np.int32)
    pf, pcl = extract_turn_board_features(paired_tt)
    assert float(pf[1]) == 1.0 and float(pf[3]) == 1.0 and float(pf[7]) == 0.0
    assert int(pcl[_turn_idx(paired_tt, "Ah", "2h")] % 4) == 3

    # Columns: hs, hs_local, hs^2, category, pair, suited, hi, lo, fd, nut fd, sd outs, dom_r, over, top.
    royal = extract_turn_combo_features(board)[2][_turn_idx(board, "Jh", "Th")]
    exp = [1, 0.5, 1, 1, 0, 1, 9 / 12, 8 / 12, 0, 0, 0, 10 / 13, 0, 0]
    assert royal.tolist() == pytest.approx(exp, abs=1e-6)
    cf = extract_turn_combo_features(paired_tt)[2]
    assert cf[_turn_idx(paired_tt, "Ah", "2h"), 8:].tolist() == [1, 1, 0, 0, 0.5, 0]
    # Two suits tie at two board cards: the lower suit index (diamonds) is the dominant one.
    assert float(cf[_turn_idx(paired_tt, "Ad", "2h"), 11]) == 1.0
    assert cf[_turn_idx(paired_tt, "8c", "6s"), 10:].tolist() == [1, 0, 0.5, 0]
    live, suits = np.setdiff1d(np.arange(52), board), np.bincount(board & 3, minlength=4)
    rmask = int(np.bitwise_or.reduce(1 << (board >> 2)))
    pairs = np.triu_indices(48, k=1)
    assert np.array_equal(extract_street_combo_features(board, live, *pairs, suits, rmask)[0], cl)

    spr_f = encode_spr_features(np.array([0.5, 4.0], dtype=np.float32))
    assert spr_f.shape == (2, 4) and np.all(np.isfinite(spr_f))
    r = torch.ones(TURN_COMBOS, dtype=torch.float32)
    assert torch.allclose(turn_valid_opp_mass(r), turn_valid_opp_mass(r[None])[0])
    assert torch.allclose(turn_valid_opp_mass(r), torch.full((TURN_COMBOS,), 1035.0))


def test_turn_end_oracle_exact_checkdown_and_zero_sum() -> None:
    board = np.array([parse_card(c) for c in ("Ac", "Ad", "7s", "2h")], dtype=np.int32)
    rng = np.random.default_rng(11)
    r0 = torch.from_numpy(rng.dirichlet(np.ones(TURN_COMBOS)).astype(np.float32))
    r1 = torch.from_numpy(rng.dirichlet(np.ones(TURN_COMBOS)).astype(np.float32))

    # Tiny SPR -> pure checkdown across all 48 rivers: matches exact 48-river showdown (1/44).
    tiny_sol = solve_turn_end_pbs(
        board, 1e-5, r0, r1, iters=64, bet_fractions=(), raise_fractions=()
    )
    quads = _turn_idx(board, "Ah", "As")
    assert float(tiny_sol.cfv_p0[quads]) == pytest.approx(
        0.5 * float(turn_valid_opp_mass(r1)[quads]), rel=1e-3
    )

    # Sparse known showdown: Quads Aces (P0) vs 98o (P1) -> exact cluster EVs +0.5 / -0.5.
    sp0, sp1 = torch.zeros(TURN_COMBOS), torch.zeros(TURN_COMBOS)
    air = _turn_idx(board, "9c", "8d")
    sp0[quads], sp1[air] = 1.0, 1.0
    sp_sol = solve_turn_end_pbs(
        board, 1e-5, sp0, sp1, iters=64, bet_fractions=(), raise_fractions=()
    )
    cq, ca = int(sp_sol.clusters[quads]), int(sp_sol.clusters[air])
    assert float(sp_sol.m0[cq]) == 1.0 and float(sp_sol.m1[ca]) == 1.0
    assert float(sp_sol.v0[cq]) == pytest.approx(0.5, abs=1e-3)
    assert float(sp_sol.v1[ca]) == pytest.approx(-0.5, abs=1e-3)

    sol = solve_turn_end_pbs(board, 2.0, r0, r1, iters=32)
    assert abs(float((r0 * sol.cfv_p0).sum() + (r1 * sol.cfv_p1).sum())) < 1e-4
    assert float(sol.m0.sum()) == pytest.approx(1.0, abs=1e-5)
    assert float(sol.m1.sum()) == pytest.approx(1.0, abs=1e-5)


def test_all_in_turn_pays_exact_showdown_equity() -> None:
    board = np.array([parse_card(c) for c in ("Ac", "Ad", "7s", "2h")], dtype=np.int32)
    rng = np.random.default_rng(23)
    r0 = torch.from_numpy(rng.dirichlet(np.ones(TURN_COMBOS)).astype(np.float32))
    r1 = torch.from_numpy(rng.dirichlet(np.ones(TURN_COMBOS)).astype(np.float32))
    all_in = solve_turn_end_pbs(board, 0.0, r0, r1)
    assert float(r0 @ all_in.cfv_p0 + r1 @ all_in.cfv_p1) == pytest.approx(0.0, abs=1e-5)
    river_limit = solve_turn_end_pbs(board, 1e-4, r0, r1, iters=32)
    assert torch.allclose(all_in.cfv_p0, river_limit.cfv_p0, rtol=0.0, atol=1e-3)
    assert torch.allclose(all_in.cfv_p1, river_limit.cfv_p1, rtol=0.0, atol=1e-3)

    quads, air = _turn_idx(board, "Ah", "As"), _turn_idx(board, "9c", "8d")
    only_quads, only_air = torch.zeros(TURN_COMBOS), torch.zeros(TURN_COMBOS)
    only_quads[quads], only_air[air] = 1.0, 1.0
    nuts_vs_air = solve_turn_end_pbs(board, 0.0, only_quads, only_air)
    assert float(nuts_vs_air.cfv_p0[quads]) == pytest.approx(0.5, abs=1e-6)
    assert float(nuts_vs_air.cfv_p1[air]) == pytest.approx(-0.5, abs=1e-6)


def test_generate_turn_pbs_dataset_cli_and_validation(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    out = tmp_path / "turn_pbs.npz"
    args = f"generate-turn-pbs --out {out} --samples 4 --iters 8 --seed 5 --device cpu".split()
    cli_main(args)
    assert "Generated 4 exact 48-river Turn-End PBSs" in capsys.readouterr().out
    data = np.load(out)
    assert data["boards"].shape == (4, 4) and data["cfv0"].shape == (4, TURN_COMBOS)
    assert data["v0"].shape == (4, TURN_CLUSTERS) and data["v1"].shape == (4, TURN_CLUSTERS)
    assert float(np.abs(data["v0"]).max()) > 0.05 and float(np.abs(data["v1"]).max()) > 0.05
    zs = (data["r0"] * data["cfv0"]).sum(axis=1) + (data["r1"] * data["cfv1"]).sum(axis=1)
    assert np.allclose(zs, 0.0, atol=1e-4)

    all_in = tmp_path / "all_in.npz"
    cli_main(f"generate-turn-pbs --out {all_in} --samples 2 --all-in-frac 1.0 --device cpu".split())
    assert np.load(all_in)["spr"].tolist() == [0.0, 0.0]

    vb, vr = np.array([0, 1, 2, 3], dtype=np.int32), torch.ones(TURN_COMBOS, dtype=torch.float32)
    for msg, fn in (
        ("valid card", lambda: extract_turn_board_features(np.array([0, 1, 2]))),
        ("distinct", lambda: extract_turn_board_features(np.array([0, 0, 2, 3]))),
        ("reaches", lambda: solve_turn_end_pbs(vb, 1.0, torch.ones(10), vr)),
        ("spr must be non-negative", lambda: solve_turn_end_pbs(vb, -0.1, vr, vr)),
        ("Invalid dataset args", lambda: generate_turn_pbs_dataset(out, num_samples=0)),
        (
            "Invalid dataset args",
            lambda: generate_turn_pbs_dataset(out, num_samples=1, min_spr=2.0, max_spr=1.0),
        ),
        (
            "all_in_frac=1.1",
            lambda: generate_turn_pbs_dataset(out, num_samples=1, all_in_frac=1.1),
        ),
    ):
        with pytest.raises(ValueError, match=msg):
            fn()
