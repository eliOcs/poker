"""CLI subcommands that score turn play against exactly solved rivers."""

from __future__ import annotations

import argparse
from collections import defaultdict
from collections.abc import Callable
from functools import partial
from pathlib import Path

import numpy as np
import torch

from deepcfr.cli_args import non_negative_int, parse_torch_device, positive_int
from deepcfr.cli_solve import register_solve_commands
from deepcfr.pbs import (
    ALL_IN_SPR,
    FLOP_TO_TURN_IDX,
    load_turn_cfv_bin,
    play_live_turns,
    solve_turn_pbs,
    solve_turn_river,
    turn_play_exploitability,
)


def _deal_turns(
    flop_spots: Path, count: int, seed: int
) -> list[tuple[np.ndarray, float, torch.Tensor, torch.Tensor]]:
    """Deal one turn card onto randomly chosen flop spots that still have chips behind."""
    data = dict(np.load(flop_spots))
    rng = np.random.default_rng(seed)
    turns = []
    for i in rng.permutation(np.flatnonzero(data["spr"] > ALL_IN_SPR)):
        flop = data["boards"][i]
        card = int(rng.integers(len(FLOP_TO_TURN_IDX)))
        r0, r1 = (torch.from_numpy(data[k][i][FLOP_TO_TURN_IDX[card]]) for k in ("r0", "r1"))
        if r0.sum() > 0 and r1.sum() > 0:
            board = np.sort(np.append(flop, np.setdiff1d(np.arange(52), flop)[card]))
            turns.append((board.astype(np.int32), float(data["spr"][i]), r0, r1))
        if len(turns) == count:
            return turns
    raise ValueError(f"{flop_spots} has only {len(turns)} usable spots, need {count}")


def _sample_size(raw: str) -> int:
    n = positive_int(raw)
    if n < 2:
        raise argparse.ArgumentTypeError("needs at least 2 spots to estimate a margin")
    return n


def _mean_with_margin(pot_fractions: np.ndarray) -> str:
    margin = 1.96 * pot_fractions.std(ddof=1) / len(pot_fractions) ** 0.5
    return f"{pot_fractions.mean() * 100:.2f} ± {margin * 100:.2f}% pot"


def _cmd_turn_play_verify(args: argparse.Namespace) -> None:
    nets = [load_turn_cfv_bin(p).to(args.device).eval() for p in args.turn_net]
    turns = [
        (board, spr, r0.to(args.device), r1.to(args.device))
        for board, spr, r0, r1 in _deal_turns(args.flop_spots, args.batch, args.seed)
    ]
    score = partial(turn_play_exploitability, river_iters=args.river_iters)
    scores: dict[str, list[float]] = defaultdict(list)

    for spot in turns:
        board, spr, r0, r1 = spot
        spr_t = torch.tensor([spr], device=args.device)
        for name, net in zip(args.turn_net, nets, strict=True):
            play = solve_turn_pbs(board[None], spr_t, r0[None], r1[None], net, iters=args.iters)
            scores[str(name)].append(score(*spot, play.tree, play.avg_strategies))
        for iters in args.joint_iters:
            joint = solve_turn_river(*spot, iters=iters)
            lost = score(*spot, joint.tree, joint.strategies)
            scores[f"joint solve, {iters} iterations"].append(lost)
    for iters in args.live_iters:
        plays = play_live_turns(turns, iters=iters, device=args.device)
        scores[f"live search, {iters} iterations"] = [
            score(*spot, *play) for spot, play in zip(turns, plays, strict=True)
        ]
    lost_by = {name: np.array(lost) for name, lost in scores.items()}
    first = lost_by[str(args.turn_net[0])]
    for name, lost in lost_by.items():
        print(f"{name}: a perfect opponent wins {_mean_with_margin(lost)}")
        if lost is not first:
            print(f"  less than the first network by {_mean_with_margin(first - lost)}")


def register_study_subcommands(
    add_parser: Callable[..., argparse.ArgumentParser], default_dev: str
) -> None:
    """Register the commands that solve turns exactly and check play against them."""
    register_solve_commands(add_parser, default_dev)
    p = add_parser(
        "turn-play-verify",
        help="Exact exploitability of turn play by networks, joint solves and Node",
    )
    p.add_argument("--turn-net", type=Path, nargs="+", required=True)
    p.add_argument("--flop-spots", type=Path, required=True, help="Flop PBS dataset (.npz)")
    p.add_argument("--batch", type=_sample_size, default=40)
    p.add_argument("--iters", type=positive_int, default=80)
    p.add_argument("--river-iters", type=positive_int, default=192)
    p.add_argument(
        "--joint-iters", type=positive_int, nargs="+", default=[], help="Compare with joint solves"
    )
    p.add_argument(
        "--live-iters",
        type=positive_int,
        nargs="+",
        default=[],
        help="Compare with the turn search of the Node engine, which takes 64 in production",
    )
    p.add_argument("--seed", type=non_negative_int, default=42)
    p.add_argument("--device", type=parse_torch_device, default=default_dev)
    p.set_defaults(func=_cmd_turn_play_verify)
