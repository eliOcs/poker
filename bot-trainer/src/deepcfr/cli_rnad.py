"""CLI subcommands for Regularized Nash Dynamics (RNaD) verification, training, and evaluation."""

from __future__ import annotations

import argparse
from collections.abc import Callable
from dataclasses import replace
from typing import get_args

import numpy as np
import torch

from deepcfr.cli_args import (
    non_negative_int,
    parse_torch_device,
    positive_float,
    positive_int,
    stack_bb_float,
)
from deepcfr.games.nlhe6max_state import FULL_RING_SEATS, NUM_SEATS
from deepcfr.games.tables import sample_tables
from deepcfr.policy import load_policy
from deepcfr.rnad import (
    CopiedPlay,
    NLHERNaDConfig,
    PolicyFn,
    RNaDConfig,
    RNaDDistillConfig,
    RNaDEvalResult,
    Specialist,
    blueprint_policy,
    distill_blueprint_to_rnad,
    distill_specialists_to_rnad,
    eval_rnad_vs_pool,
    export_rnad_binary,
    load_rnad_checkpoint,
    play_match,
    read_rnad_checkpoint,
    rnad_policy,
    train_attacker,
    train_rnad_leduc,
    train_rnad_nlhe,
)
from deepcfr.scripted_opponents import parse_opponent_pool_name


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
        nhead=args.nhead,
        num_layers=args.num_layers,
        micro_batch_size=args.micro_batch_size,
        eta=args.eta,
        lr=args.lr,
        anchor_every=args.anchor_every,
        anchor_ema=args.anchor_ema,
        min_lr=args.min_lr,
        exploration_eps=args.exploration_eps,
        update_epochs=args.update_epochs,
        min_stack_bb=args.min_stack_bb,
        max_stack_bb=args.max_stack_bb,
        tournament_share=args.tournament_share,
        seed=args.seed,
        device=args.device,
        out_dir=args.out_dir,
        resume_from=args.resume,
        save_every=args.save_every,
        use_native=not args.no_native,
    )
    for st in train_rnad_nlhe(cfg).history:
        print(
            f"[RNaD NLHE] round={st.round_idx:3d} | p_loss={st.policy_loss:.4f} | "
            f"v_loss={st.value_loss:.4f} | H={st.entropy:.3f}"
        )


def _load_specialist(spec: list[str], device: torch.device) -> Specialist:
    checkpoint, players, stacks_bb, tournament_share = spec
    fewest, most = players.split("-")
    shallowest, deepest = stacks_bb.split("-")
    return Specialist(
        load_rnad_checkpoint(checkpoint, device),
        players=(int(fewest), int(most)),
        stack_range_bb=(float(shallowest), float(deepest)),
        tournament_share=float(tournament_share),
    )


def _cmd_rnad_distill(args: argparse.Namespace) -> None:
    names = RNaDDistillConfig.__dataclass_fields__.keys() & vars(args).keys()
    cfg = RNaDDistillConfig(**{name: getattr(args, name) for name in names})
    if args.blueprint is None:
        specialists = [_load_specialist(spec, args.device) for spec in args.specialist]
        result = distill_specialists_to_rnad(specialists, cfg)
    else:
        result = distill_blueprint_to_rnad(load_policy(args.blueprint, device=args.device)[0], cfg)
    for st in result.history:
        print(
            f"[RNaD Distill] round={st.round_idx:3d} | kl={st.kl_loss:.4f} | "
            f"v_loss={st.value_loss:.4f}"
        )


def _format_score(res: RNaDEvalResult) -> str:
    return (
        f"deals={res.deals} | hands={res.hands} | "
        f"{res.bb_per_100:+.2f} ± {res.ci95_bb_per_100:.2f} BB/100"
    )


def _cmd_rnad_eval(args: argparse.Namespace) -> None:
    res = eval_rnad_vs_pool(
        load_rnad_checkpoint(args.checkpoint, args.device),
        num_seats=args.seats,
        opponent_pool=args.opponents,
        deals=args.deals,
        stack_range_bb=(args.min_stack_bb, args.max_stack_bb),
        seed=args.seed,
        device=args.device,
    )
    print(f"[RNaD Eval] seats={args.seats} | opponents={args.opponents} | {_format_score(res)}")


def _load_opponent(args: argparse.Namespace) -> PolicyFn:
    if args.blueprint is None:
        return rnad_policy(load_rnad_checkpoint(args.opponent, args.device))
    if args.max_players > NUM_SEATS or args.tournament_share > 0.0:
        raise ValueError(f"Deep CFR blueprints play cash games of 2 to {NUM_SEATS} players")
    return blueprint_policy(load_policy(args.blueprint, device=args.device)[0])


def _play_sampled_tables(hero: PolicyFn, field: PolicyFn, args: argparse.Namespace) -> str:
    tables = sample_tables(
        np.random.default_rng(args.seed),
        args.deals,
        players=(args.min_players, args.max_players),
        stack_range_bb=(args.min_stack_bb, args.max_stack_bb),
        tournament_share=args.tournament_share,
    )
    return _format_score(play_match(hero, field, tables, seed=args.seed, device=args.device))


def _cmd_rnad_match(args: argparse.Namespace) -> None:
    field = _load_opponent(args)
    hero = rnad_policy(load_rnad_checkpoint(args.checkpoint, args.device))
    print(f"[RNaD Match] {_play_sampled_tables(hero, field, args)}")


def _cmd_rnad_attack(args: argparse.Namespace) -> None:
    target = _load_opponent(args)
    start, saved = (
        load_rnad_checkpoint(args.start, args.device),
        read_rnad_checkpoint(args.start)[1],
    )
    shared = vars(args).keys() & NLHERNaDConfig.__dataclass_fields__.keys()
    options = {name: getattr(args, name) for name in shared}
    # Training must not see the deals that score the attacker.
    options |= {"seed": args.seed + 1, "eta": 0.0, "min_lr": args.lr / 10, "update_epochs": 2}
    attacker = train_attacker(target, start, replace(saved, **options), live=args.live)
    print(f"[RNaD Attack] {_play_sampled_tables(attacker, target, args)}")


def _cmd_rnad_export(args: argparse.Namespace) -> None:
    out = export_rnad_binary(args.checkpoint, args.out)
    size_mb = out.stat().st_size / (1024 * 1024)
    print(f"[RNaD Export] {args.checkpoint} -> {out} ({size_mb:.2f} MB)")


def _add_stack_range_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--min-stack-bb", type=stack_bb_float, default=20.0)
    p.add_argument("--max-stack-bb", type=stack_bb_float, default=200.0)


def _add_table_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--min-players", type=positive_int, default=2)
    p.add_argument("--max-players", type=positive_int, default=6)
    _add_stack_range_args(p)
    p.add_argument(
        "--tournament-share",
        type=float,
        default=0.0,
        help="share in [0, 1] of tables that play for prize money instead of chips",
    )


def _add_opponent_args(p: argparse.ArgumentParser) -> None:
    opponent = p.add_mutually_exclusive_group(required=True)
    opponent.add_argument("--opponent", help="an RNaD checkpoint")
    opponent.add_argument("--blueprint", help="a Deep CFR checkpoint")
    p.add_argument("--deals", type=positive_int, default=10_000)
    _add_table_args(p)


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

    t = add_parser("rnad-train", help="Train 2-9 player NLHE ActionSequenceTransformer with RNaD")
    t.add_argument("--rounds", type=positive_int, default=20)
    t.add_argument("--hands-per-round", type=positive_int, default=64)
    _add_table_args(t)
    t.add_argument("--d-model", type=positive_int, default=128)
    t.add_argument("--nhead", type=positive_int, default=4, help="heads; must divide --d-model")
    t.add_argument("--num-layers", type=positive_int, default=2)
    t.add_argument(
        "--micro-batch-size",
        type=positive_int,
        default=2048,
        help="decisions per forward/backward pass; lower it to save VRAM",
    )
    t.add_argument("--eta", type=positive_float, default=0.20)
    t.add_argument("--lr", type=positive_float, default=3e-4)
    t.add_argument(
        "--min-lr", type=positive_float, help="cosine-decay --lr to this over --rounds rounds"
    )
    t.add_argument("--anchor-every", type=positive_int, default=5)
    t.add_argument(
        "--anchor-ema",
        type=float,
        default=0.0,
        help="per-round rate in [0, 1] of the averaged policy to anchor to and play; 0 disables it",
    )
    t.add_argument(
        "--exploration-eps",
        type=float,
        default=0.0,
        help="share in [0, 1) of uniform legal play for the one seat that explores in some hands",
    )
    t.add_argument(
        "--update-epochs", type=positive_int, default=1, help="optimizer steps per rollout batch"
    )
    t.add_argument("--seed", type=non_negative_int, default=42)
    t.add_argument("--device", type=parse_torch_device, default=default_dev)
    t.add_argument("--out-dir", type=str, default=None)
    t.add_argument("--resume", help="checkpoint to continue from for --rounds more rounds")
    t.add_argument(
        "--save-every", type=non_negative_int, default=0, help="rounds between saves to --out-dir"
    )
    t.add_argument("--no-native", action="store_true", help="Collect rollouts in Python")
    t.set_defaults(func=_cmd_rnad_train)

    d = add_parser("rnad-distill", help="Copy a blueprint, or several specialists, into one net")
    teacher = d.add_mutually_exclusive_group(required=True)
    teacher.add_argument("--blueprint", help="a Deep CFR checkpoint")
    teacher.add_argument(
        "--specialist",
        nargs=4,
        action="append",
        metavar=("CHECKPOINT", "PLAYERS", "STACKS_BB", "TOURNAMENT_SHARE"),
        help="an RNaD checkpoint to copy at its own tables, such as `cash.pt 5-9 5-200 0`; "
        "repeat it for each specialist",
    )
    sizes = {"rounds": 100, "hands-per-round": 1024, "min-players": 2, "max-players": 6}
    sizes |= {"d-model": 256, "nhead": 8, "num-layers": 4, "micro-batch-size": 2048}
    sizes |= {"steps-per-round": 1}
    for name, default in sizes.items():
        d.add_argument(f"--{name}", type=positive_int, default=default)
    d.add_argument(
        "--odd-seat-share",
        type=float,
        default=0.0,
        help="share in [0, 1] of hands where one seat plays a distorted style",
    )
    d.add_argument(
        "--only",
        choices=get_args(CopiedPlay),
        help="copy only play before the flop, or flop and turn play with two players left",
    )
    d.add_argument("--lr", type=positive_float, default=1e-3)
    d.add_argument("--min-lr", type=positive_float, default=1e-4, help="cosine-decay --lr to this")
    d.add_argument("--seed", type=non_negative_int, default=42)
    d.add_argument("--device", type=parse_torch_device, default=default_dev)
    d.add_argument("--out-dir")
    d.set_defaults(func=_cmd_rnad_distill)

    e = add_parser("rnad-eval", help="Evaluate an RNaD checkpoint on 2-9 player duplicate deals")
    e.add_argument("--checkpoint", required=True)
    e.add_argument("--seats", type=int, choices=range(2, FULL_RING_SEATS + 1), default=NUM_SEATS)
    e.add_argument("--deals", type=positive_int, default=100)
    _add_stack_range_args(e)
    e.add_argument("--seed", type=non_negative_int, default=42)
    e.add_argument("--device", type=parse_torch_device, default=default_dev)
    e.add_argument("--opponents", type=parse_opponent_pool_name, default="mixed")
    e.set_defaults(func=_cmd_rnad_eval)

    m = add_parser("rnad-match", help="Play an RNaD checkpoint against copies of another policy")
    m.add_argument("--checkpoint", required=True)
    _add_opponent_args(m)
    m.add_argument("--seed", type=non_negative_int, default=42)
    m.add_argument("--device", type=parse_torch_device, default=default_dev)
    m.set_defaults(func=_cmd_rnad_match)

    a = add_parser("rnad-attack", help="Train an attacker against a policy and score what it wins")
    a.add_argument("--start", required=True, help="RNaD checkpoint the attacker learns from")
    _add_opponent_args(a)
    a.add_argument(
        "--live",
        action="store_true",
        help="attack only the decisions that the live engine takes from the blueprint",
    )
    a.add_argument("--rounds", type=positive_int, default=160)
    a.add_argument("--hands-per-round", type=positive_int, default=4096)
    a.add_argument("--lr", type=positive_float, default=2e-4)
    a.add_argument("--exploration-eps", type=float, default=0.05)
    a.add_argument("--micro-batch-size", type=positive_int, default=1024)
    a.add_argument("--seed", type=non_negative_int, default=42)
    a.add_argument("--device", type=parse_torch_device, default=default_dev)
    a.set_defaults(func=_cmd_rnad_attack)

    x = add_parser("rnad-export", help="Export an RNaD checkpoint to compact .rnad binary format")
    x.add_argument("--checkpoint", required=True)
    x.add_argument("--out", required=True)
    x.set_defaults(func=_cmd_rnad_export)
