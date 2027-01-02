"""CLI subcommands that play against engines in other processes."""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from dataclasses import asdict, replace
from functools import partial
from pathlib import Path

import numpy as np
import torch

from deepcfr.arena import (
    PolicyConcretePlayer,
    SubprocessEnginePlayer,
    benchmark_external_engine,
    play_duplicate_match,
)
from deepcfr.cli_args import (
    add_table_args,
    non_negative_int,
    parse_torch_device,
    positive_float,
    positive_int,
    sample_deal_tables,
    stack_bb_float,
)
from deepcfr.deviation_scan import scan_deviations, summarize_deviations
from deepcfr.engine_copy import compare_play, record_play
from deepcfr.engine_match import Challenger, NetworkPlayer, StartEngine, play_engine_match
from deepcfr.games.nlhe6max_state import FULL_RING_SEATS, Street
from deepcfr.policy import load_policy
from deepcfr.raise_scan import scan_raises
from deepcfr.rnad import (
    distill_recorded_play,
    load_rnad_checkpoint,
    read_rnad_checkpoint,
    score_duplicate_deals,
)
from deepcfr.steal import measure_steal

_SERVE_SCRIPT = Path(__file__).resolve().parents[3] / "src" / "backend" / "deepcfr" / "serve.js"
_HELD_OUT_DEALS = 10  # one in so many deals tests a copy instead of teaching it
_STREETS: dict[str, Street] = {"preflop": 0, "flop": 1, "turn": 2, "river": 3}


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


def _start_challenger(args: argparse.Namespace) -> Callable[[], Challenger]:
    if args.challenger.suffix != ".pt":
        return _node_engine(args.challenger_engine, args.challenger)
    torch.set_num_threads(1)  # every worker asks for one decision at a time
    return partial(NetworkPlayer, load_rnad_checkpoint(args.challenger, torch.device("cpu")))


def _cmd_engine_match(args: argparse.Namespace) -> None:
    args.out.parent.mkdir(parents=True, exist_ok=True)
    match = play_engine_match(
        _start_challenger(args),
        _node_engine(args.baseline_engine, args.baseline),
        sample_deal_tables(args),
        seed=args.seed,
        workers=args.workers,
    )
    args.out.write_text("".join(f"{json.dumps(asdict(hand))}\n" for hand in match.hands))
    deals = np.array([hand.deal for hand in match.hands])
    won, luck = np.array([(hand.challenger_bb, hand.luck_bb) for hand in match.hands]).T
    adjusted, raw = score_duplicate_deals(won - luck, deals), score_duplicate_deals(won, deals)
    print(
        f"The challenger wins {adjusted.bb_per_100:+.1f} +/- {adjusted.ci95_bb_per_100:.1f} BB/100 "
        f"over {raw.deals} deals ({raw.hands} hands)\n"
        f"  with luck left in: {raw.bb_per_100:+.1f} +/- {raw.ci95_bb_per_100:.1f}"
    )
    for (street, source), count in sorted(match.challenger_decisions.items()):
        print(f"  {list(_STREETS)[street]} {source}: {count} decisions")


def _cmd_steal(args: argparse.Namespace) -> None:
    with _node_engine(args.engine, args.blueprint)() as engine:
        steal = measure_steal(
            engine,
            players=args.players,
            raise_bb=args.raise_bb,
            stack_bb=args.stack_bb,
            deals=args.deals,
            seed=args.seed,
        )
    print(
        f"The big blind folds {steal.big_blind_folds:.1%} +/- {steal.ci95:.1%}. Raising to "
        f"{args.raise_bb:g} BB instead of folding wins at least {steal.gain_bb:+.2f} BB, "
        f"or {steal.gain_bb_per_100:+.2f} BB/100 over all hands"
    )


def _cmd_scan_raises(args: argparse.Namespace) -> None:
    if len(args.stacks_bb) not in (1, args.players):
        raise SystemExit(f"{len(args.stacks_bb)} stacks given for {args.players} players")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    stacks = args.stacks_bb * args.players if len(args.stacks_bb) == 1 else args.stacks_bb
    with _node_engine(args.engine, args.blueprint)() as engine, args.out.open("w") as out:
        spots = []
        for spot in scan_raises(
            engine, stacks, deals=args.deals_per_batch, min_chance=args.min_chance, seed=args.seed
        ):
            out.write(f"{json.dumps(asdict(spot))}\n")
            spots.append(spot)
    weak = [spot for spot in spots if spot.gain_bb > spot.ci95_bb]
    weak.sort(key=lambda spot: -spot.gain_bb_per_100)
    print(
        f"Raising wins in {len(weak)} of {len(spots)} spots: at least "
        f"{sum(spot.gain_bb_per_100 for spot in weak):+.2f} BB/100 in all"
    )
    for spot in weak[:10]:
        print(
            f"  {spot.gain_bb_per_100:+.2f} BB/100  {spot.line}: raise to {spot.raise_bb:g}, "
            f"all fold {spot.folds:.1%} (needs {spot.folds_needed:.1%})"
        )


def _cmd_scan_deviations(args: argparse.Namespace) -> None:
    if args.deals < 2:
        raise SystemExit("one deal cannot show how much results vary")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    found = scan_deviations(
        _node_engine(args.engine, args.blueprint),
        sample_deal_tables(args),
        _STREETS[args.street],
        seed=args.seed,
        workers=args.workers,
    )
    args.out.write_text("".join(f"{json.dumps(asdict(deviation))}\n" for deviation in found))
    print(f"{len(found)} changes tried on the {args.street} over {args.deals} deals")
    for kind in summarize_deviations(found, args.deals):
        print(
            f"  {kind.played} -> {kind.instead}: {kind.gain_bb_per_100:+.2f} +/- "
            f"{kind.ci95_bb_per_100:.2f} BB/100 ({kind.tries} tries)"
        )


def _cmd_engine_copy(args: argparse.Namespace) -> None:
    play = record_play(
        _node_engine(args.engine, args.blueprint),
        sample_deal_tables(args),
        seed=args.seed,
        workers=args.workers,
    )
    held_out = play.deal % _HELD_OUT_DEALS == 0
    lessons, unseen = play.take(~held_out).lessons(), play.take(held_out)
    start, saved = (
        load_rnad_checkpoint(args.start, args.device),
        read_rnad_checkpoint(args.start)[1],
    )
    options = {"rounds": args.epochs, "lr": args.lr, "min_lr": args.lr / 20, "seed": args.seed}
    options |= {"micro_batch_size": args.batch_size, "device": args.device, "out_dir": args.out_dir}
    copied = distill_recorded_play(start, lessons, replace(saved, resume_from=None, **options))
    print(f"Learned from {len(lessons[0])} decisions. Play that differs in {len(unseen)} others:")
    before, after = (compare_play(net, unseen, device=args.device) for net in (start, copied))
    for was, now in zip(before, after, strict=True):
        print(f"  {now.kind}: {was.share:.1%} -> {now.share:.1%} ({now.decisions} decisions)")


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

    parser = add_parser("engine-match", help="Match between two Node engines on duplicate deals")
    models = {
        "challenger": "exported .rnad or .dcp model, or an RNaD .pt checkpoint to play without search",
        "baseline": "exported .rnad or .dcp model",
    }
    for side, model in models.items():
        parser.add_argument(f"--{side}", type=Path, required=True, help=model)
        parser.add_argument(
            f"--{side}-engine",
            type=Path,
            default=_SERVE_SCRIPT,
            help="serve.js to run, for example of another checkout",
        )
    parser.add_argument("--deals", type=positive_int, default=1000)
    add_table_args(parser)
    parser.add_argument("--seed", type=non_negative_int, default=0)
    parser.add_argument("--workers", type=positive_int, default=1)
    parser.add_argument(
        "--out", type=Path, required=True, help=".jsonl file for the score of every hand"
    )
    parser.set_defaults(func=_cmd_engine_match)

    steal = add_parser(
        "steal-check", help="What the small blind gains by raising the hands it would fold"
    )
    steal.add_argument("--blueprint", type=Path, required=True, help="exported .rnad or .dcp model")
    steal.add_argument("--engine", type=Path, default=_SERVE_SCRIPT, help="serve.js to run")
    steal.add_argument("--players", type=positive_int, default=FULL_RING_SEATS)
    steal.add_argument("--raise-bb", type=positive_float, default=6.5)
    steal.add_argument("--stack-bb", type=stack_bb_float, default=100.0)
    steal.add_argument("--deals", type=positive_int, default=2_000_000)
    steal.add_argument("--seed", type=non_negative_int, default=0)
    steal.set_defaults(func=_cmd_steal)

    scan = add_parser(
        "scan-raises", help="Find preflop folds that an opponent should turn into raises"
    )
    scan.add_argument("--blueprint", type=Path, required=True, help="exported .rnad or .dcp model")
    scan.add_argument("--engine", type=Path, default=_SERVE_SCRIPT, help="serve.js to run")
    scan.add_argument("--players", type=positive_int, default=FULL_RING_SEATS)
    scan.add_argument(
        "--stacks-bb",
        type=stack_bb_float,
        nargs="+",
        default=[100.0],
        help="one stack for everyone, or one for each player from the button",
    )
    scan.add_argument("--min-chance", type=positive_float, default=0.001)
    scan.add_argument("--deals-per-batch", type=positive_int, default=10_000)
    scan.add_argument("--seed", type=non_negative_int, default=0)
    scan.add_argument("--out", type=Path, required=True, help="JSON lines, one per spot")
    scan.set_defaults(func=_cmd_scan_raises)

    deviations = add_parser(
        "scan-deviations", help="Find other actions that win against an engine on one street"
    )
    deviations.add_argument(
        "--blueprint", type=Path, required=True, help="exported .rnad or .dcp model"
    )
    deviations.add_argument("--engine", type=Path, default=_SERVE_SCRIPT, help="serve.js to run")
    deviations.add_argument("--street", choices=_STREETS, required=True)
    deviations.add_argument("--deals", type=positive_int, default=1000)
    add_table_args(deviations)
    deviations.add_argument("--seed", type=non_negative_int, default=0)
    deviations.add_argument("--workers", type=positive_int, default=1)
    deviations.add_argument("--out", type=Path, required=True, help="JSON lines, one per change")
    deviations.set_defaults(func=_cmd_scan_deviations)

    copy = add_parser("engine-copy", help="Teach a network to play like an engine and its searches")
    copy.add_argument("--blueprint", type=Path, required=True, help="exported .rnad or .dcp model")
    copy.add_argument("--engine", type=Path, default=_SERVE_SCRIPT, help="serve.js to run")
    copy.add_argument("--start", required=True, help="RNaD checkpoint the copy learns from")
    copy.add_argument("--deals", type=positive_int, default=36_000)
    add_table_args(copy)
    copy.add_argument("--workers", type=positive_int, default=1)
    copy.add_argument("--epochs", type=positive_int, default=12)
    copy.add_argument("--batch-size", type=positive_int, default=2048)
    copy.add_argument("--lr", type=positive_float, default=3e-4)
    copy.add_argument("--seed", type=non_negative_int, default=0)
    copy.add_argument("--device", type=parse_torch_device, default=default_dev)
    copy.add_argument("--out-dir", required=True, help="folder for the copy, rnad_nlhe.pt")
    copy.set_defaults(func=_cmd_engine_copy)
