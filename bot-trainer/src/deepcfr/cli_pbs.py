"""CLI subcommands for PBS solvers and counterfactual value networks."""

from __future__ import annotations

import argparse

import numpy as np
import torch

from deepcfr.cli_args import non_negative_int, parse_torch_device, positive_int
from deepcfr.pbs import (
    RIVER_COMBOS,
    build_river_board_index,
    build_river_tree,
    eval_fold_cfv,
    eval_showdown_cfv,
)


def _cmd_river_verify(args: argparse.Namespace) -> None:
    rng = np.random.default_rng(args.seed)
    boards = np.stack([rng.choice(52, 5, replace=False) for _ in range(args.batch)], axis=0)
    dev = args.device
    idx = build_river_board_index(boards, device=dev)
    spr = torch.from_numpy(
        np.exp(rng.uniform(np.log(0.25), np.log(15.0), size=args.batch)).astype(np.float32)
    ).to(dev)
    tree = build_river_tree(spr)
    opp = torch.ones((args.batch, RIVER_COMBOS), dtype=torch.float32, device=dev) / RIVER_COMBOS
    stakes = torch.ones(args.batch, dtype=torch.float32, device=dev)
    fd = eval_fold_cfv(idx, opp, stakes)
    sd = eval_showdown_cfv(idx, opp, stakes)
    print(
        f"[River PBS] batch={args.batch} device={dev} nodes={len(tree.nodes)} "
        f"decisions={len(tree.decision_ids)} fold_mean={float(fd.mean()):.4f} "
        f"sd_mean={float(sd.mean()):.6f}"
    )


def configure_river_verify_parser(parser: argparse.ArgumentParser, default_dev: str) -> None:
    parser.add_argument("--batch", type=positive_int, default=32)
    parser.add_argument("--seed", type=non_negative_int, default=42)
    parser.add_argument("--device", type=parse_torch_device, default=default_dev)
    parser.set_defaults(func=_cmd_river_verify)
