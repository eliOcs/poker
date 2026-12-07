"""Tests for GPU-CFR (arXiv:2609.11923) exact solver on Leduc Hold'em."""

from collections.abc import Iterator
from contextlib import contextmanager

import pytest
import torch

from deepcfr.games import leduc
from deepcfr.gpu_cfr import GpuCfrSolver, compile_leduc, compute_exploitability
from deepcfr.gpu_cfr.compiler import ChanceNode, DecisionNode, TerminalNode, compile_efg


def test_leduc_uniform_strategy_is_exploitable() -> None:
    game = compile_leduc("cpu")
    exp_u = compute_exploitability(game, game.uniform_strategy_ia)
    assert exp_u.exploitability > 1.0


def test_gpu_cfr_leduc_converges_to_nash() -> None:
    device = "cuda" if torch.cuda.is_available() else "cpu"
    game = compile_leduc(device)
    solver = GpuCfrSolver(game)
    stats = solver.solve(1000, use_cuda_graph=(device == "cuda"), steps_per_graph=50)
    assert stats.iterations == 1000

    res = compute_exploitability(game, solver.average_strategy_ia())
    leduc_nash_value_p0 = -0.08565
    assert abs(res.game_value_p0 - leduc_nash_value_p0) < 0.005, (
        f"Unexpected game value: {res.game_value_p0}"
    )
    assert res.exploitability < 0.005, f"Exploitability too high: {res.exploitability}"


@contextmanager
def _deterministic_cuda() -> Iterator[None]:
    # CUDA's index_add_ sums floats with atomics in a varying order, so two runs
    # of the same solve differ slightly unless PyTorch picks its ordered kernels.
    previous = torch.are_deterministic_algorithms_enabled()
    torch.use_deterministic_algorithms(True)
    try:
        yield
    finally:
        torch.use_deterministic_algorithms(previous)


@pytest.mark.skipif(not torch.cuda.is_available(), reason="CUDA required")
def test_gpu_cfr_cuda_graph_matches_eager_exactly() -> None:
    game = compile_leduc("cuda")
    s_eager = GpuCfrSolver(game)
    s_graph = GpuCfrSolver(game)

    with _deterministic_cuda():
        stats_eager = s_eager.solve(200, use_cuda_graph=False)
        stats_graph_a = s_graph.solve(100, use_cuda_graph=True, steps_per_graph=20)
        stats_graph_b = s_graph.solve(100, use_cuda_graph=True, steps_per_graph=20)
        avg_eager = s_eager.average_strategy_ia()
        avg_graph = s_graph.average_strategy_ia()
    assert stats_eager.iterations == 200
    assert stats_graph_a.iterations == 100 and stats_graph_b.iterations == 100
    assert not stats_eager.used_cuda_graph
    assert stats_graph_a.used_cuda_graph and stats_graph_b.used_cuda_graph
    assert torch.equal(avg_eager, avg_graph)


def test_leduc_compiler_and_solver_reject_invalid_inputs() -> None:
    root = leduc.initial_state()
    assert root.legal_actions() == []
    with pytest.raises(ValueError, match="non-decision"):
        _ = root.acting
    with pytest.raises(ValueError, match="non-terminal"):
        root.terminal_utility_p0()
    first_dec = leduc.chance_outcomes(root)[0][2]
    with pytest.raises(ValueError, match="non-chance"):
        leduc.chance_outcomes(first_dec)
    with pytest.raises(ValueError, match="Illegal Leduc action"):
        leduc.apply_action(first_dec, leduc.ACTION_FOLD)

    bad_specs = [
        ("empty_chance", lambda _s: ChanceNode([]), "no outcomes"),
        ("empty_legal", lambda _s: DecisionNode(0, "k", [], [0.0]), "no legal actions"),
        ("dup_legal", lambda _s: DecisionNode(0, "k", [0, 0], [0.0]), "duplicate legal"),
        ("oob_legal", lambda _s: DecisionNode(0, "k", [2], [0.0]), "out of range"),
    ]
    for _name, classify, pattern in bad_specs:
        with pytest.raises(ValueError, match=pattern):
            compile_efg(0, classify, lambda s, a: s + a + 1, max_actions=2, device="cpu")

    def inconsistent_infoset(state: int) -> ChanceNode[int] | DecisionNode[int] | TerminalNode:
        if state == 0:
            return ChanceNode([(0, 0.5, 1), (1, 0.5, 2)])
        if state == 1:
            return DecisionNode(0, "same", [0], [0.0])
        if state == 2:
            return DecisionNode(1, "same", [0], [0.0])
        return TerminalNode(0.0)

    with pytest.raises(ValueError, match="Inconsistent infoset"):
        compile_efg(0, inconsistent_infoset, lambda _s, _a: 3, max_actions=2, device="cpu")

    game = compile_leduc("cpu")
    solver = GpuCfrSolver(game)
    zero_stats = solver.solve(0, use_cuda_graph=False)
    assert zero_stats.iterations == 0 and not zero_stats.used_cuda_graph
    assert torch.allclose(solver.average_strategy_ia(), game.uniform_strategy_ia)
    with pytest.raises(ValueError, match="non-negative"):
        solver.solve(-1)
    with pytest.raises(ValueError, match="positive"):
        solver.solve(1, steps_per_graph=0)

    for bad_strat, pattern in [
        (torch.zeros(game.num_infosets, 1), "Expected strategy table shape"),
        (torch.zeros(game.num_ia - 1), "Expected strategy_ia shape"),
        (torch.zeros(1, 1, 1), "1D or 2D"),
        (torch.full((game.num_ia,), -0.1), "finite and non-negative"),
        (torch.zeros(game.num_ia), "sum to 1"),
    ]:
        with pytest.raises(ValueError, match=pattern):
            compute_exploitability(game, bad_strat)

    def overflow_game(state: int) -> DecisionNode[int] | TerminalNode:
        if state == 0:
            return DecisionNode(0, "p0", [0, 1, 2], [0.0])
        return TerminalNode(3e38 if state == 1 else -3e38)

    compiled_overflow = compile_efg(
        0, overflow_game, lambda _s, a: a + 1, max_actions=3, device="cpu"
    )
    overflow_solver = GpuCfrSolver(compiled_overflow)
    overflow_solver.solve(2, use_cuda_graph=False)
    with pytest.raises(RuntimeError, match="strategy_sum"):
        overflow_solver.average_strategy_ia()
