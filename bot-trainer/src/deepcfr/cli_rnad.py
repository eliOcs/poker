"""CLI subcommands for Regularized Nash Dynamics (RNaD) verification and training."""

from __future__ import annotations

import argparse
from collections.abc import Callable

from deepcfr.cli_args import non_negative_int, parse_torch_device, positive_float, positive_int
from deepcfr.rnad import RNaDConfig, train_rnad_leduc


def _cmd_rnad_verify(args: argparse.Namespace) -> None:
    cfg = RNaDConfig(
        outer_iters=args.outer_iters,
        inner_steps=args.inner_steps,
        eta=args.eta,
        lr=args.lr,
        hidden_dim=args.hidden,
        seed=args.seed,
        device=args.device,
    )
    res = train_rnad_leduc(cfg)
    for pt in res.history:
        print(
            f"[RNaD Leduc] outer={pt.outer_iter:2d} | "
            f"last-iterate exploitability={pt.exploitability:.4f} | gv_p0={pt.game_value_p0:+.5f}"
        )


def register_rnad_subcommands(
    add_parser: Callable[..., argparse.ArgumentParser], default_dev: str
) -> None:
    """Register RNaD subcommands on the main `deepcfr` CLI parser."""
    p = add_parser(
        "rnad-verify",
        help="Verify reservoir-free RNaD last-iterate convergence on Leduc Hold'em",
    )
    p.add_argument("--outer-iters", type=positive_int, default=15)
    p.add_argument("--inner-steps", type=positive_int, default=80)
    p.add_argument("--eta", type=positive_float, default=0.50)
    p.add_argument("--lr", type=positive_float, default=3e-3)
    p.add_argument("--hidden", type=positive_int, default=128)
    p.add_argument("--seed", type=non_negative_int, default=42)
    p.add_argument("--device", type=parse_torch_device, default=default_dev)
    p.set_defaults(func=_cmd_rnad_verify)
