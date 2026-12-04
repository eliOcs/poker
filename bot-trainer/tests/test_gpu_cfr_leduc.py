"""Tests for GPU-CFR (arXiv:2609.11923) exact solver on Leduc Hold'em."""

from collections.abc import Iterator
from contextlib import contextmanager

import pytest
import torch

from deepcfr.gpu_cfr import GpuCfrSolver, compile_leduc, compute_exploitability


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
        stats_graph = s_graph.solve(200, use_cuda_graph=True, steps_per_graph=20)
        avg_eager = s_eager.average_strategy_ia()
        avg_graph = s_graph.average_strategy_ia()
    assert stats_eager.iterations == 200
    assert stats_graph.iterations == 200
    assert not stats_eager.used_cuda_graph
    assert stats_graph.used_cuda_graph
    assert torch.equal(avg_eager, avg_graph)
