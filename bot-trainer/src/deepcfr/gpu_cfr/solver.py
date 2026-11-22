"""GPU-CFR+ Solver with Static Dataflow and CUDA Graph Replay (arXiv:2609.11923).

Runs alternating Linear CFR+ over a compiled static dataflow graph:
- Dual-lane reach buffers (player 0 and player 1) with static chance folding.
- Depth-level batched forward reach propagation and backward CFV accumulation.
- Optional CUDA Graph Replay capturing `steps_per_graph` full iterations into
  a single GPU launch with zero Python or kernel-dispatch overhead.
"""

from __future__ import annotations

import time
from dataclasses import dataclass

import torch

from .compiler import CompiledGame, PlayerId


def _noop() -> None:
    return None


@dataclass
class SolveStats:
    iterations: int
    elapsed_sec: float
    iters_per_sec: float
    used_cuda_graph: bool


@dataclass(frozen=True)
class _CapturedGraph:
    graph: torch.cuda.CUDAGraph
    steps: int


class GpuCfrSolver:
    """Alternating Linear CFR+ over static flat GPU arrays."""

    def __init__(self, game: CompiledGame) -> None:
        self.game = game
        dev = game.device

        # Persistent CFR state (static addresses -> CUDA Graph safe!)
        self.regret_sum = torch.zeros(game.num_ia, dtype=torch.float32, device=dev)
        self.strategy_sum = torch.zeros(game.num_ia, dtype=torch.float32, device=dev)
        self.strategy = game.uniform_strategy_ia.clone()
        self.iter_weight = torch.zeros(1, dtype=torch.float32, device=dev)

        # Static scratch buffers (allocated once so addresses never change!)
        self._root_init = torch.zeros(game.num_nodes, dtype=torch.float32, device=dev)
        self._root_init[0] = 1.0
        self._reach_p0 = torch.zeros(game.num_nodes, dtype=torch.float32, device=dev)
        self._reach_p1 = torch.zeros(game.num_nodes, dtype=torch.float32, device=dev)
        self._val = torch.zeros(game.num_nodes, dtype=torch.float32, device=dev)
        self._cfv_ia = torch.zeros(game.num_ia, dtype=torch.float32, device=dev)
        self._info_scratch = torch.zeros(game.num_infosets, dtype=torch.float32, device=dev)
        self._info_reach = torch.zeros(game.num_infosets, dtype=torch.float32, device=dev)

        ia_player = game.infoset_player.index_select(0, game.ia_to_infoset)
        self._ia_mask_p0 = (ia_player == 0).to(torch.float32)
        self._ia_mask_p1 = (ia_player == 1).to(torch.float32)

        self._captured: _CapturedGraph | None = None
        self.iterations: int = 0

    def _compute_forward_reaches(self) -> None:
        g = self.game
        reaches = (self._reach_p0, self._reach_p1)
        for reach in reaches:
            reach.copy_(self._root_init)

        for lvl in g.levels:
            if lvl.chance_src.numel() > 0:
                for reach in reaches:
                    reach.index_copy_(0, lvl.chance_dst, reach.index_select(0, lvl.chance_src))
            for edge_player, src, dst, ia in (
                (0, lvl.p0_src, lvl.p0_dst, lvl.p0_ia),
                (1, lvl.p1_src, lvl.p1_dst, lvl.p1_ia),
            ):
                if src.numel() == 0:
                    continue
                strat = self.strategy.index_select(0, ia)
                act_reach = reaches[edge_player]
                other_reach = reaches[1 - edge_player]
                act_reach.index_copy_(0, dst, act_reach.index_select(0, src) * strat)
                other_reach.index_copy_(0, dst, other_reach.index_select(0, src))

    def _accumulate_average_strategy(
        self,
        own_nodes: torch.Tensor,
        own_node_infosets: torch.Tensor,
        own_reach: torch.Tensor,
        active_mask: torch.Tensor,
    ) -> None:
        g = self.game
        self._info_reach.zero_()
        self._info_reach.index_add_(0, own_node_infosets, own_reach.index_select(0, own_nodes))
        self._info_reach.div_(g.infoset_size)
        ia_own_reach = self._info_reach.index_select(0, g.ia_to_infoset)
        self.strategy_sum.add_(self.strategy * ia_own_reach * self.iter_weight * active_mask)

    def _update_strategy_from_regrets(self, active_mask: torch.Tensor) -> None:
        g = self.game
        self._info_scratch.zero_()
        self._info_scratch.index_add_(0, g.ia_to_infoset, self.regret_sum)
        regret_norm = self._info_scratch.index_select(0, g.ia_to_infoset)
        new_strat = torch.where(
            regret_norm > 1e-9,
            self.regret_sum / torch.clamp(regret_norm, min=1e-9),
            g.uniform_strategy_ia,
        )
        self.strategy.copy_(self.strategy * (1.0 - active_mask) + new_strat * active_mask)

    def _update_player(self, player: PlayerId) -> None:
        """One alternating Linear CFR+ half-step for `player` (0 or 1), fully static."""
        g = self.game
        self._compute_forward_reaches()

        if player == 0:
            self._val.copy_(g.terminal_u0)
            opp_reach = self._reach_p1
            own_reach = self._reach_p0
            mask = self._ia_mask_p0
            own_nodes = g.p0_nodes
            own_node_infosets = g.p0_node_infosets
        else:
            self._val.copy_(g.terminal_u0).neg_()
            opp_reach = self._reach_p0
            own_reach = self._reach_p1
            mask = self._ia_mask_p1
            own_nodes = g.p1_nodes
            own_node_infosets = g.p1_node_infosets

        self._cfv_ia.zero_()

        for lvl in reversed(g.levels):
            if lvl.chance_src.numel() > 0:
                contrib = self._val.index_select(0, lvl.chance_dst) * lvl.chance_prob
                self._val.index_add_(0, lvl.chance_src, contrib)
            for edge_player, src, dst, ia in (
                (0, lvl.p0_src, lvl.p0_dst, lvl.p0_ia),
                (1, lvl.p1_src, lvl.p1_dst, lvl.p1_ia),
            ):
                if src.numel() == 0:
                    continue
                child_v = self._val.index_select(0, dst)
                strat = self.strategy.index_select(0, ia)
                self._val.index_add_(0, src, child_v * strat)
                if edge_player == player:
                    cf_r = g.node_chance_reach.index_select(0, src) * opp_reach.index_select(0, src)
                    self._cfv_ia.index_add_(0, ia, cf_r * child_v)

        self._info_scratch.zero_()
        self._info_scratch.index_add_(0, g.ia_to_infoset, self.strategy * self._cfv_ia)
        node_ev_ia = self._info_scratch.index_select(0, g.ia_to_infoset)
        inst_regret = self._cfv_ia - node_ev_ia

        updated_r = torch.clamp(self.regret_sum + inst_regret, min=0.0)
        self.regret_sum.copy_(self.regret_sum * (1.0 - mask) + updated_r * mask)

        self._accumulate_average_strategy(own_nodes, own_node_infosets, own_reach, mask)
        self._update_strategy_from_regrets(mask)

    def _one_iteration(self) -> None:
        self.iter_weight.add_(1.0)
        self._update_player(0)
        self._update_player(1)

    def _build_cuda_graph(self, steps_per_graph: int) -> _CapturedGraph:
        assert self.game.device.type == "cuda"
        # Warmup on a side stream (required by PyTorch CUDA Graph capture)
        s = torch.cuda.Stream()
        s.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(s):
            r_bak = self.regret_sum.clone()
            ss_bak = self.strategy_sum.clone()
            st_bak = self.strategy.clone()
            iw_bak = self.iter_weight.clone()
            for _ in range(2):
                self._one_iteration()
            self.regret_sum.copy_(r_bak)
            self.strategy_sum.copy_(ss_bak)
            self.strategy.copy_(st_bak)
            self.iter_weight.copy_(iw_bak)
        torch.cuda.current_stream().wait_stream(s)

        graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(graph):
            for _ in range(steps_per_graph):
                self._one_iteration()
        return _CapturedGraph(graph=graph, steps=steps_per_graph)

    @torch.no_grad()
    def solve(
        self,
        iterations: int,
        *,
        use_cuda_graph: bool = True,
        steps_per_graph: int = 20,
    ) -> SolveStats:
        """Run `iterations` of alternating Linear CFR+."""
        if iterations < 0:
            raise ValueError(f"iterations must be non-negative, got {iterations}")
        if steps_per_graph <= 0:
            raise ValueError(f"steps_per_graph must be positive, got {steps_per_graph}")
        can_graph = use_cuda_graph and self.game.device.type == "cuda" and iterations >= steps_per_graph
        captured: _CapturedGraph | None = None
        if can_graph:
            if self._captured is None or self._captured.steps != steps_per_graph:
                self._captured = self._build_cuda_graph(steps_per_graph)
            captured = self._captured

        sync = torch.cuda.synchronize if self.game.device.type == "cuda" else _noop
        sync()
        t0 = time.perf_counter()

        remaining = iterations
        if captured is not None:
            n_replays = remaining // captured.steps
            for _ in range(n_replays):
                captured.graph.replay()
            remaining -= n_replays * captured.steps
            self.iterations += n_replays * captured.steps

        for _ in range(remaining):
            self._one_iteration()
            self.iterations += 1

        sync()
        elapsed = time.perf_counter() - t0
        return SolveStats(
            iterations=iterations,
            elapsed_sec=elapsed,
            iters_per_sec=iterations / max(elapsed, 1e-9),
            used_cuda_graph=captured is not None,
        )

    @torch.no_grad()
    def average_strategy_ia(self) -> torch.Tensor:
        """Return normalized average strategy over compact IA indices [num_ia]."""
        g = self.game
        if not torch.isfinite(self.strategy_sum).all() or bool((self.strategy_sum < 0.0).any()):
            raise RuntimeError("invalid negative or non-finite values in accumulated strategy_sum")
        denom = torch.zeros(g.num_infosets, dtype=torch.float32, device=g.device)
        denom.index_add_(0, g.ia_to_infoset, self.strategy_sum)
        if not torch.isfinite(denom).all() or bool((denom < 0.0).any()):
            raise RuntimeError("invalid negative or non-finite values in accumulated strategy totals")
        denom_ia = denom.index_select(0, g.ia_to_infoset)
        return torch.where(
            denom_ia > 0.0,
            self.strategy_sum / torch.clamp(denom_ia, min=1e-30),
            g.uniform_strategy_ia,
        )

    @torch.no_grad()
    def average_strategy_table(self) -> torch.Tensor:
        """Return average strategy as dense table [num_infosets, max_actions]."""
        g = self.game
        avg_ia = self.average_strategy_ia()
        table = torch.zeros((g.num_infosets, g.max_actions), dtype=torch.float32, device=g.device)
        table[g.ia_to_infoset, g.ia_to_action] = avg_ia
        return table
