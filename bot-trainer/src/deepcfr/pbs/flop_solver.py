"""GPU-batched depth-limited HU Flop PBS solver backed by CompactFlopCFVNet."""

from __future__ import annotations

import numpy as np
import torch

from .flop_features import FLOP_COMBOS, FLOP_LIVE_CARDS, extract_flop_combo_features
from .turn_cfv_net import CompactTurnCFVNet
from .turn_solver import TurnSolveResult, solve_street_pbs, street_exploitability

FlopSolveResult = TurnSolveResult


def solve_flop_pbs(
    boards3: np.ndarray | torch.Tensor,
    spr: torch.Tensor,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
    *,
    iters: int = 64,
    bet_fractions: tuple[float, ...] = (0.33, 0.75),
    raise_fractions: tuple[float, ...] = (1.0,),
    max_raises: int = 2,
    device: torch.device | None = None,
) -> FlopSolveResult:
    """Solve a batch of HU flop PBSs with alternating DCFR+ backed by a Flop CFV net."""
    if iters < 1:
        raise ValueError(f"iters must be >= 1, got {iters}")
    arr = (
        boards3.detach().cpu().numpy() if isinstance(boards3, torch.Tensor) else np.asarray(boards3)
    )
    if arr.ndim != 2 or arr.shape[1] != 3 or arr.shape[0] == 0:
        raise ValueError(f"Expected boards3 of shape [B, 3] with B > 0, got {arr.shape}")
    bsz = int(arr.shape[0])
    if reach_p0.shape != (bsz, FLOP_COMBOS) or reach_p1.shape != (bsz, FLOP_COMBOS):
        raise ValueError(f"Expected reach tensors of shape ({bsz}, {FLOP_COMBOS})")

    feats_list = [extract_flop_combo_features(arr[b]) for b in range(bsz)]
    bf_t = torch.from_numpy(np.stack([f[0] for f in feats_list], axis=0))
    cl_t = torch.from_numpy(np.stack([f[1] for f in feats_list], axis=0))
    cf_t = torch.from_numpy(np.stack([f[2] for f in feats_list], axis=0))
    return solve_street_pbs(
        bf_t,
        cl_t,
        spr,
        reach_p0,
        reach_p1,
        leaf_net,
        live_cards=FLOP_LIVE_CARDS,
        combo_feats=cf_t,
        iters=iters,
        bet_fractions=bet_fractions,
        raise_fractions=raise_fractions,
        max_raises=max_raises,
        device=device,
    )


def flop_exploitability(
    result: FlopSolveResult,
    spr: torch.Tensor,
    reach_p0: torch.Tensor,
    reach_p1: torch.Tensor,
    leaf_net: CompactTurnCFVNet,
) -> torch.Tensor:
    """Compute depth-limited Nash exploitability (in pot fractions) for each flop PBS."""
    return street_exploitability(
        result, spr, reach_p0, reach_p1, leaf_net, live_cards=FLOP_LIVE_CARDS
    )
