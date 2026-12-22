"""Behavioral tests for batched HU river tree and exact card-removal terminal evaluators."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.games.cards import evaluate_7cards_batch, parse_card
from deepcfr.pbs import (
    RIVER_COMBOS,
    RiverNode,
    build_river_board_index,
    build_river_tree,
    eval_fold_cfv,
    eval_showdown_cfv,
    river_exploitability,
    solve_river_pbs,
)


def _combo_index_for(board5: np.ndarray, c_a: int, c_b: int) -> int:
    live = np.flatnonzero(~np.isin(np.arange(52), board5))
    lo, hi = (c_a, c_b) if c_a < c_b else (c_b, c_a)
    i, j = int(np.searchsorted(live, lo)), int(np.searchsorted(live, hi))
    pi, pj = np.triu_indices(47, k=1)
    hits = np.flatnonzero((pi == i) & (pj == j))
    assert len(hits) == 1
    return int(hits[0])


def test_exact_card_removal_fold_and_showdown_parity() -> None:
    rng = np.random.default_rng(123)
    royal = np.array([parse_card(c) for c in ("As", "Ks", "Qs", "Js", "Ts")], dtype=np.int32)
    rand_b = rng.choice(52, 5, replace=False).astype(np.int32)
    boards = np.stack([royal, rand_b], axis=0)
    idx = build_river_board_index(torch.from_numpy(boards))

    opp = torch.from_numpy(rng.random((2, RIVER_COMBOS)).astype(np.float32))
    opp_s = opp.gather(1, idx.sorted_to_orig)
    stakes = torch.tensor([0.75, 2.5], dtype=torch.float32)

    fd_2d = eval_fold_cfv(idx, opp_s, stakes).gather(1, idx.orig_to_sorted).numpy()
    sd_2d = eval_showdown_cfv(idx, opp_s, stakes).gather(1, idx.orig_to_sorted).numpy()
    fd_3d = eval_fold_cfv(idx, opp_s[None], stakes[None])[0].gather(1, idx.orig_to_sorted).numpy()
    sd_3d = (
        eval_showdown_cfv(idx, opp_s[None], stakes[None])[0].gather(1, idx.orig_to_sorted).numpy()
    )
    assert np.allclose(fd_2d, fd_3d, atol=1e-6)
    assert np.allclose(sd_2d, sd_3d, atol=1e-6)
    assert np.allclose(sd_2d[0], 0.0, atol=1e-5)

    pi, pj = np.triu_indices(47, k=1)
    live = np.flatnonzero(~np.isin(np.arange(52), rand_b))
    c0, c1 = live[pi], live[pj]
    c7 = np.column_stack([c0, c1, np.broadcast_to(rand_b, (RIVER_COMBOS, 5))])
    rk = evaluate_7cards_batch(c7)
    disjoint = (
        (c0[:, None] != c0[None, :])
        & (c0[:, None] != c1[None, :])
        & (c1[:, None] != c0[None, :])
        & (c1[:, None] != c1[None, :])
    )
    w = opp[1].numpy()
    assert np.allclose(fd_2d[1], 2.5 * (disjoint @ w), atol=5e-4)
    assert np.allclose(
        sd_2d[1], 2.5 * ((disjoint * np.sign(rk[:, None] - rk[None, :])) @ w), atol=5e-4
    )


def _assert_terminal(node: RiverNode, kind: str, actor: int, stakes: list[float]) -> None:
    assert node.kind == kind and node.actor == actor and node.stakes is not None
    assert torch.allclose(node.stakes, torch.tensor(stakes, dtype=torch.float32))


def test_river_tree_spr_masking_and_validation() -> None:
    tree = build_river_tree(torch.tensor([0.2, 6.0], dtype=torch.float32))
    root = tree.nodes[0]
    assert root.legal is not None
    assert root.legal.tolist() == [[True, False, False, True], [True, True, True, True]]

    ip_after_check = tree.nodes[root.children[0]]
    _assert_terminal(tree.nodes[ip_after_check.children[0]], "showdown", -1, [0.5, 0.5])

    ip_vs_half = tree.nodes[root.children[1]]
    assert ip_vs_half.legal is not None
    assert ip_vs_half.legal.tolist() == [[True, True, False, False], [True, True, True, True]]
    _assert_terminal(tree.nodes[ip_vs_half.children[0]], "fold", 0, [0.5, 0.5])
    _assert_terminal(tree.nodes[ip_vs_half.children[1]], "showdown", -1, [0.7, 1.0])

    oop_vs_raise = tree.nodes[ip_vs_half.children[2]]
    _assert_terminal(tree.nodes[oop_vs_raise.children[0]], "fold", 1, [0.7, 1.0])
    _assert_terminal(tree.nodes[oop_vs_raise.children[1]], "showdown", -1, [0.7, 3.0])

    ip_vs_jam = tree.nodes[root.children[3]]
    assert len(ip_vs_jam.children) == 2 and ip_vs_jam.legal is not None
    assert ip_vs_jam.legal.tolist() == [[True, True], [True, True]]
    _assert_terminal(tree.nodes[ip_vs_jam.children[0]], "fold", 0, [0.5, 0.5])
    _assert_terminal(tree.nodes[ip_vs_jam.children[1]], "showdown", -1, [0.7, 6.5])

    for msg, fn in (
        ("spr", lambda: build_river_tree(torch.tensor([0.0]))),
        ("max_raises", lambda: build_river_tree(torch.tensor([1.0]), max_raises=0)),
        ("shape", lambda: build_river_board_index(np.array([0, 1, 2, 3, 4]))),
        ("card IDs", lambda: build_river_board_index(np.array([[0, 1, 2, 3, 52]]))),
        ("distinct", lambda: build_river_board_index(np.array([[0, 0, 2, 3, 4]]))),
    ):
        with pytest.raises(ValueError, match=msg):
            fn()


def test_river_pbs_convergence_homogeneity_and_clairvoyance() -> None:
    rng = np.random.default_rng(99)
    boards = np.stack([rng.choice(52, 5, replace=False) for _ in range(3)], axis=0).astype(np.int32)
    spr = torch.tensor([0.2, 1.2, 6.0], dtype=torch.float32)
    r0 = torch.from_numpy(rng.dirichlet(np.ones(RIVER_COMBOS), size=3).astype(np.float32))
    r1 = torch.from_numpy(rng.dirichlet(np.ones(RIVER_COMBOS), size=3).astype(np.float32))

    idx = build_river_board_index(boards)
    res16 = solve_river_pbs(boards, spr, r0, r1, iters=16, board_index=idx)
    res128 = solve_river_pbs(boards, spr, r0, r1, iters=128, board_index=idx)
    zs = (r0 * res128.cfv_p0).sum(dim=1) + (r1 * res128.cfv_p1).sum(dim=1)
    assert torch.allclose(zs, torch.zeros(3), atol=1e-5)

    expl16 = river_exploitability(res16, r0, r1)
    expl128 = river_exploitability(res128, r0, r1)
    assert bool((expl128 < 0.005).all().item()) and float(expl128.mean()) < float(expl16.mean())

    scaled = solve_river_pbs(boards, spr, r0, 4.0 * r1, iters=128, board_index=idx)
    assert torch.allclose(scaled.cfv_p0, 4.0 * res128.cfv_p0, atol=1e-6)
    assert torch.allclose(scaled.cfv_p1, res128.cfv_p1, atol=1e-6)
    assert torch.allclose(scaled.root_strategy, res128.root_strategy, atol=1e-6)
    tiny_scale = 2.0**-24  # ~6e-8 -> joint valid_mass ~3.5e-15 (well below 1e-12)
    tiny = solve_river_pbs(
        boards, spr, tiny_scale * r0, tiny_scale * r1, iters=128, board_index=idx
    )
    tiny_expl = river_exploitability(tiny, tiny_scale * r0, tiny_scale * r1)
    assert torch.allclose(tiny_expl, expl128, atol=1e-6)

    # Clairvoyance game at SPR=1.0 (pot jam): nuts jams 100%, air bluffs 50%, catcher calls 50%.
    board = np.array([parse_card(c) for c in ("2c", "7d", "Jc", "4s", "8h")], dtype=np.int32)
    nuts = _combo_index_for(board, parse_card("Th"), parse_card("9h"))
    air = _combo_index_for(board, parse_card("3d"), parse_card("5s"))
    catcher = _combo_index_for(board, parse_card("Ac"), parse_card("Js"))
    p0 = torch.zeros((1, RIVER_COMBOS), dtype=torch.float32)
    p0[0, nuts] = 0.5
    p0[0, air] = 0.5
    p1 = torch.zeros((1, RIVER_COMBOS), dtype=torch.float32)
    p1[0, catcher] = 1.0
    cv = solve_river_pbs(
        board[None], torch.tensor([1.0]), p0, p1, iters=200, bet_fractions=(), raise_fractions=()
    )
    assert float(river_exploitability(cv, p0, p1)[0]) < 0.002
    assert float(cv.root_strategy[0, 1, nuts]) > 0.98
    assert 0.45 < float(cv.root_strategy[0, 1, air]) < 0.55
    assert abs(float(cv.cfv_p0[0, nuts]) - 1.0) < 0.02
    assert abs(float(cv.cfv_p0[0, air]) - (-0.5)) < 0.02
    ip_vs_jam = cv.tree.nodes[0].children[1]
    catcher_sorted = int(cv.index.orig_to_sorted[0, catcher])
    assert 0.45 < float(cv.avg_strategies[ip_vs_jam][0, 1, catcher_sorted]) < 0.55

    for msg, fn in (
        ("iters", lambda: solve_river_pbs(board[None], torch.tensor([1.0]), p0, p1, iters=0)),
        (
            "reach",
            lambda: solve_river_pbs(board[None], torch.tensor([1.0]), torch.ones((1, 10)), p1),
        ),
    ):
        with pytest.raises(ValueError, match=msg):
            fn()


def test_river_verify_cli(capsys: pytest.CaptureFixture[str]) -> None:
    cli_main(["river-verify", "--batch", "2", "--iters", "32", "--seed", "7", "--device", "cpu"])
    out = capsys.readouterr().out
    assert "[River PBS] batch=2 iters=32" in out and "expl mean=" in out
