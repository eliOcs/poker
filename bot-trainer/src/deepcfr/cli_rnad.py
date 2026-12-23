"""CLI subcommands for Regularized Nash Dynamics (RNaD) verification and training."""

from __future__ import annotations

import argparse
from collections.abc import Callable

from deepcfr.cli_args import non_negative_int, parse_torch_device, positive_float, positive_int
from deepcfr.rnad import NLHERNaDConfig, RNaDConfig, train_rnad_leduc, train_rnad_nlhe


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
    for pt in train_rnad_leduc(cfg).history:
        print(
            f"[RNaD Leduc] outer={pt.outer_iter:2d} | "
            f"last-iterate exploitability={pt.exploitability:.4f} | gv_p0={pt.game_value_p0:+.5f}"
        )


def _cmd_rnad_train(args: argparse.Namespace) -> None:
    cfg = NLHERNaDConfig(
        rounds=args.rounds,
        hands_per_round=args.hands_per_round,
        min_players=args.min_players,
        max_players=args.max_players,
        d_model=args.d_model,
        eta=args.eta,
        lr=args.lr,
        anchor_every=args.anchor_every,
        seed=args.seed,
        device=args.device,
        out_dir=args.out_dir,
    )
    for st in train_rnad_nlhe(cfg).history:
        print(
            f"[RNaD NLHE] round={st.round_idx:3d} | p_loss={st.policy_loss:.4f} | "
            f"v_loss={st.value_loss:.4f} | H={st.entropy:.3f}"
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

    t = add_parser("rnad-train", help="Train 2-6 player NLHE ActionSequenceTransformer with RNaD")
    t.add_argument("--rounds", type=positive_int, default=20)
    t.add_argument("--hands-per-round", type=positive_int, default=64)
    t.add_argument("--min-players", type=positive_int, default=2)
    t.add_argument("--max-players", type=positive_int, default=6)
    t.add_argument("--d-model", type=positive_int, default=128)
    t.add_argument("--eta", type=positive_float, default=0.20)
    t.add_argument("--lr", type=positive_float, default=3e-4)
    t.add_argument("--anchor-every", type=positive_int, default=5)
    t.add_argument("--seed", type=non_negative_int, default=42)
    t.add_argument("--device", type=parse_torch_device, default=default_dev)
    t.add_argument("--out-dir", type=str, default=None)
    t.set_defaults(func=_cmd_rnad_train)
