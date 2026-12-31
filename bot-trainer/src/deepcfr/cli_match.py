"""CLI subcommands that play against engines in other processes."""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path

import numpy as np

from deepcfr.arena import (
    PolicyConcretePlayer,
    SubprocessEnginePlayer,
    benchmark_external_engine,
    play_duplicate_match,
)
from deepcfr.cli_args import non_negative_int, positive_int, stack_bb_float
from deepcfr.engine_match import StartEngine, play_engine_match
from deepcfr.games.tables import sample_tables
from deepcfr.policy import load_policy
from deepcfr.rnad import score_duplicate_deals

_SERVE_SCRIPT = Path(__file__).resolve().parents[3] / "src" / "backend" / "deepcfr" / "serve.js"
_STREETS = ("preflop", "flop", "turn", "river")


def _cmd_vs_engine(args: argparse.Namespace) -> None:
    policy, meta = load_policy(args.blueprint, device=args.device, mode=args.mode)
    neural = PolicyConcretePlayer(policy)
    print(
        f"Loaded Deep CFR {args.blueprint} (iter={meta.iteration}) "
        f"vs external engine {args.engine_bin} --blueprint {args.engine_blueprint}"
    )

    with SubprocessEnginePlayer(
        args.engine_bin, ["serve", "--blueprint", args.engine_blueprint]
    ) as ext:
        r1 = play_duplicate_match(
            neural,
            ext,
            focal_name="deepcfr",
            field_name="noregrets",
            num_deals=args.deals,
            stack_mode=args.stack_mode,
            seed=args.seed,
        )
        print(
            f"  1 Deep CFR vs 5 noregrets ({r1.hands_played} dup hands, {r1.stack_mode}): "
            f"{r1.focal_mbb_per_hand:+8.1f} +/- {r1.ci95_mbb:6.1f} mbb/hand"
        )

        r2 = play_duplicate_match(
            ext,
            neural,
            focal_name="noregrets",
            field_name="deepcfr",
            num_deals=args.deals,
            stack_mode=args.stack_mode,
            seed=args.seed + 1000,
        )
        print(
            f"  1 noregrets vs 5 Deep CFR ({r2.hands_played} dup hands, {r2.stack_mode}): "
            f"{r2.focal_mbb_per_hand:+8.1f} +/- {r2.ci95_mbb:6.1f} mbb/hand "
            f"(negative = Deep CFR wins)"
        )

        if args.baseline_engine:
            print("\nExternal engine (noregrets) apples-to-apples baseline:")
            ranges_path: Path | None = None
            if args.ranges_json:
                ranges_path = Path(args.ranges_json)
                if not ranges_path.exists():
                    raise FileNotFoundError(f"ranges JSON not found: {ranges_path}")
            evals, preflop = benchmark_external_engine(
                ext,
                ranges_json_path=ranges_path,
                deals=args.deals,
                stack_mode=args.stack_mode,
                seed=args.seed,
            )
            for ev in evals:
                print(
                    f"  noregrets vs {ev.opponent_name:10s} ({ev.hands_played:5d} dup hands, {ev.stack_mode}): "
                    f"{ev.mbb_per_hand:+8.1f} +/- {ev.ci95_mbb:6.1f} mbb/hand"
                )
            if preflop is not None:
                print(
                    f"  noregrets Acevedo MPT 100bb preflop ({len(preflop.spots)} spots): "
                    f"mean_L1={preflop.overall_l1:.3f} | "
                    f"top1={preflop.overall_top1 * 100:.1f}% | allin_freq={preflop.overall_allin_freq * 100:.2f}%"
                )


def _node_engine(script: Path, blueprint: Path) -> StartEngine:
    args = [str(script), "serve", "--blueprint", str(blueprint)]
    return lambda: SubprocessEnginePlayer("node", args)


def _cmd_engine_match(args: argparse.Namespace) -> None:
    args.out.parent.mkdir(parents=True, exist_ok=True)
    tables = sample_tables(
        np.random.default_rng([args.seed, 1]),
        args.deals,
        players=(2, 2),
        stack_range_bb=(args.stack_bb, args.stack_bb),
    )
    match = play_engine_match(
        _node_engine(args.challenger_engine, args.challenger),
        _node_engine(args.baseline_engine, args.baseline),
        tables,
        seed=args.seed,
        workers=args.workers,
    )
    args.out.write_text("".join(f"{json.dumps(asdict(hand))}\n" for hand in match.hands))
    score = score_duplicate_deals(
        np.array([hand.challenger_bb for hand in match.hands]),
        np.array([hand.deal for hand in match.hands]),
    )
    print(
        f"The challenger wins {score.bb_per_100:+.1f} +/- {score.ci95_bb_per_100:.1f} BB/100 "
        f"over {score.deals} deals ({score.hands} hands)"
    )
    for (street, source), count in sorted(match.challenger_decisions.items()):
        print(f"  {_STREETS[street]} {source}: {count} decisions")


def register_match_subcommands(
    add_parser: Callable[..., argparse.ArgumentParser], default_dev: str
) -> None:
    p_vs = add_parser("vs-engine", help="Duplicate 6-max head-to-head benchmark vs noregrets serve")
    p_vs.add_argument("--blueprint", required=True, help="Deep CFR .pt checkpoint")
    p_vs.add_argument(
        "--engine-bin", required=True, help="Path to external engine binary (e.g. noregrets)"
    )
    p_vs.add_argument(
        "--engine-blueprint",
        required=True,
        help="Path to external engine blueprint (e.g. it-800m-r.nrc)",
    )
    p_vs.add_argument(
        "--deals", type=positive_int, default=100, help="Duplicate deals (x6 hands per direction)"
    )
    p_vs.add_argument("--stack-mode", choices=["fixed", "variable"], default="fixed")
    p_vs.add_argument("--mode", choices=["strategy", "advantage"], default="strategy")
    p_vs.add_argument(
        "--baseline-engine",
        action="store_true",
        help="Also run recreational & Acevedo benchmarks on external engine",
    )
    p_vs.add_argument("--ranges-json", default="../src/backend/learn-ranges.json")
    p_vs.add_argument("--seed", type=non_negative_int, default=123)
    p_vs.add_argument("--device", default=default_dev)
    p_vs.set_defaults(func=_cmd_vs_engine)

    parser = add_parser(
        "engine-match", help="Heads-up cash match between two Node engines on duplicate deals"
    )
    for side in ("challenger", "baseline"):
        parser.add_argument(
            f"--{side}", type=Path, required=True, help="exported .rnad or .dcp model"
        )
        parser.add_argument(
            f"--{side}-engine",
            type=Path,
            default=_SERVE_SCRIPT,
            help="serve.js to run, for example of another checkout",
        )
    parser.add_argument("--deals", type=positive_int, default=1000)
    parser.add_argument("--stack-bb", type=stack_bb_float, default=100.0)
    parser.add_argument("--seed", type=non_negative_int, default=0)
    parser.add_argument("--workers", type=positive_int, default=1)
    parser.add_argument(
        "--out", type=Path, required=True, help=".jsonl file for the score of every hand"
    )
    parser.set_defaults(func=_cmd_engine_match)
