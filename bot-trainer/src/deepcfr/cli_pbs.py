"""CLI subcommands for PBS solvers and counterfactual value networks."""

from __future__ import annotations

import argparse
import time

import numpy as np
import torch

from deepcfr.cli_args import non_negative_int, parse_torch_device, positive_int
from deepcfr.pbs import RIVER_COMBOS, river_exploitability, solve_river_pbs


def _cmd_river_verify(args: argparse.Namespace) -> None:
    rng = np.random.default_rng(args.seed)
    boards = np.stack([rng.choice(52, 5, replace=False) for _ in range(args.batch)], axis=0)
    dev = args.device
    spr = torch.from_numpy(
        np.exp(rng.uniform(np.log(0.25), np.log(15.0), size=args.batch)).astype(np.float32)
    ).to(dev)
    r0 = torch.from_numpy(rng.dirichlet(np.ones(RIVER_COMBOS), size=args.batch).astype(np.float32))
    r1 = torch.from_numpy(rng.dirichlet(np.ones(RIVER_COMBOS), size=args.batch).astype(np.float32))
    t0 = time.perf_counter()
    res = solve_river_pbs(boards, spr, r0, r1, iters=args.iters, device=dev)
    dt = max(time.perf_counter() - t0, 1e-9)
    expl = river_exploitability(res, r0, r1)
    zs = ((r0.to(dev) * res.cfv_p0).sum(dim=1) + (r1.to(dev) * res.cfv_p1).sum(dim=1)).abs().max()
    print(
        f"[River PBS] batch={args.batch} iters={args.iters} device={dev} "
        f"time={dt:.2f}s ({args.batch / dt:.1f} solves/s) | "
        f"expl mean={float(expl.mean()) * 100:.4f}% max={float(expl.max()) * 100:.4f}% pot | "
        f"zs_err={float(zs):.2e}"
    )


def configure_river_verify_parser(parser: argparse.ArgumentParser, default_dev: str) -> None:
    parser.add_argument("--batch", type=positive_int, default=32)
    parser.add_argument("--iters", type=positive_int, default=128)
    parser.add_argument("--seed", type=non_negative_int, default=42)
    parser.add_argument("--device", type=parse_torch_device, default=default_dev)
    parser.set_defaults(func=_cmd_river_verify)
