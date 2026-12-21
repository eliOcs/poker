from __future__ import annotations

import argparse
import json
import math
import signal
import sys
from pathlib import Path

import torch

from deepcfr.cli_args import (
    non_negative_float,
    non_negative_int,
    parse_torch_device,
    percent_int,
    positive_float,
    positive_int,
    stack_bb_float,
    unit_interval_float,
)
from deepcfr.equilibrium import EquilibriumConfig, run_equilibrium
from deepcfr.nlhe_train_config import (
    ExactStateResume,
    NativeTraversal,
    NLHETrainConfig,
    PythonTraversal,
    ResumePlan,
    TraversalBackend,
    WarmStartCheckpoint,
)
from deepcfr.policy import expand_checkpoint_features
from deepcfr.refine import Refinement, refine_strategy
from deepcfr.train_state import TRAIN_STATE_FILENAME, IterLogDict, TrainSummaryDict
from deepcfr.trainer_nlhe import (
    DistilledCheckpoints,
    StandardCheckpoints,
    StoragePlan,
    StratifiedReservoir,
    UniformReservoir,
    train_deep_cfr_nlhe,
)


def _validate_weight_power_for_iters(name: str, power: float, iterations: int) -> None:
    max_f32 = float(torch.finfo(torch.float32).max)
    if iterations > 1 and power * math.log(float(iterations)) > math.log(max_f32):
        raise ValueError(f"--{name} {power} overflows float32 weights for --iters {iterations}")


def _traversal_backend(args: argparse.Namespace) -> TraversalBackend:
    if not args.no_native:
        return NativeTraversal(
            chance_branches=2 if args.chance_branches is None else args.chance_branches,
            turn_chance_branches=args.turn_chance_branches,
            open_limp_pct=20 if args.open_limp_pct is None else args.open_limp_pct,
            sizing_jitter_pct=args.sizing_jitter_pct,
        )
    if (
        args.chance_branches is not None
        or args.turn_chance_branches != 1
        or args.open_limp_pct is not None
        or args.sizing_jitter_pct > 0
    ):
        raise ValueError(
            "--chance-branches, --turn-chance-branches, --open-limp-pct, "
            "and --sizing-jitter-pct require native traversal"
        )
    return PythonTraversal()


def _validate_storage_and_resume_flags(args: argparse.Namespace) -> None:
    if args.no_stratified_reservoir and args.reservoir_strat is not None:
        raise ValueError("--reservoir-strat cannot be combined with --no-stratified-reservoir")
    if (args.save_state_every > 0 or args.auto_resume) and not args.out_dir:
        raise ValueError("--save-state-every and --auto-resume require --out-dir")
    if sum(bool(x) for x in (args.resume_from, args.resume_state, args.auto_resume)) > 1:
        raise ValueError("--resume-from, --resume-state, and --auto-resume are mutually exclusive")


def _storage_plan(args: argparse.Namespace) -> StoragePlan:
    strat_profile = "v6" if args.reservoir_strat is None else args.reservoir_strat
    if args.sdcfr_snapshot_every > 0:
        if args.no_stratified_reservoir or not args.out_dir:
            raise ValueError("--sdcfr-snapshot-every requires stratified reservoirs and --out-dir")
        return StratifiedReservoir(
            checkpoints=DistilledCheckpoints(
                args.out_dir,
                args.save_every,
                args.sdcfr_snapshot_every,
                args.sdcfr_max_snapshots,
                args.save_state_every,
            ),
            profile=strat_profile,
        )
    checkpoints = (
        StandardCheckpoints(
            out_dir=args.out_dir,
            save_every=args.save_every,
            save_state_every=args.save_state_every,
        )
        if args.out_dir
        else None
    )
    if args.no_stratified_reservoir:
        return UniformReservoir(checkpoints=checkpoints)
    return StratifiedReservoir(checkpoints=checkpoints, profile=strat_profile)


def _resume_plan(args: argparse.Namespace) -> ResumePlan:
    if args.resume_from is not None:
        return WarmStartCheckpoint(path=args.resume_from, warm_passes=args.resume_warm_passes)
    if args.resume_state is not None:
        return ExactStateResume(path=args.resume_state)
    if args.auto_resume:
        candidate = Path(args.out_dir) / TRAIN_STATE_FILENAME
        if candidate.exists():
            print(f"[resume] loading saved training state from {candidate}", flush=True)
            return ExactStateResume(path=str(candidate))
    return None


def _print_iter_log(log: IterLogDict, iterations: int) -> None:
    print(
        f"iter {log['iter']:4d}/{iterations} | "
        f"trav={log['trav_sec']:.2f}s ({log['nodes_per_sec']:,.0f} nodes/s) | "
        f"train={log['train_sec']:.2f}s | "
        f"buf(V/Pi)={log['adv_buf']:,}/{log['strat_buf']:,} | "
        f"adv_loss={log['adv_loss']:.3f}",
        flush=True,
    )


def _train_until_stop_signal(cfg: NLHETrainConfig) -> tuple[TrainSummaryDict, int | None]:
    received_signal: int | None = None

    def handle_stop(signum: int, _frame: object) -> None:
        nonlocal received_signal
        received_signal = received_signal or signum

    prev_term, prev_int = (
        signal.signal(signal.SIGTERM, handle_stop),
        signal.signal(signal.SIGINT, handle_stop),
    )
    try:
        _policy, summary = train_deep_cfr_nlhe(
            cfg,
            on_iter=lambda log: _print_iter_log(log, cfg.iterations),
            should_stop=lambda: received_signal is not None,
        )
    finally:
        signal.signal(signal.SIGTERM, prev_term)
        signal.signal(signal.SIGINT, prev_int)
    return summary, received_signal


def _cmd_train(args: argparse.Namespace) -> None:
    _validate_weight_power_for_iters("adv-weight-power", args.adv_weight_power, args.iters)
    _validate_weight_power_for_iters("strat-weight-power", args.strat_weight_power, args.iters)
    if args.min_stack_bb > args.max_stack_bb:
        raise ValueError(
            f"--min-stack-bb ({args.min_stack_bb}) must be <= --max-stack-bb ({args.max_stack_bb})"
        )
    traversal = _traversal_backend(args)
    _validate_storage_and_resume_flags(args)
    storage = _storage_plan(args)
    resume = _resume_plan(args)
    cfg = NLHETrainConfig(
        iterations=args.iters,
        traversals_per_iter=args.traversals,
        traversal_batch_size=args.traversal_batch,
        adv_train_steps=args.adv_steps,
        strat_train_steps=args.strat_steps,
        batch_size=args.batch_size,
        hidden_dim=args.hidden_dim,
        card_embed_dim=args.card_embed_dim,
        num_blocks=args.num_blocks,
        lr=args.lr,
        min_lr_ratio=args.min_lr_ratio,
        stack_mode=args.stack_mode,
        min_stack_bb=args.min_stack_bb,
        max_stack_bb=args.max_stack_bb,
        adv_buffer_capacity=args.buf_cap,
        strat_buffer_capacity=args.buf_cap,
        max_nodes_per_hand=args.max_nodes,
        traversal=traversal,
        storage=storage,
        resume=resume,
        adv_weight_power=args.adv_weight_power,
        strat_weight_power=args.strat_weight_power,
        weighted_reservoir=not args.no_weighted_reservoir,
        normalize_advantages=not args.no_normalize_adv,
        use_amp=not args.no_amp,
        warm_start_adv=args.warm_start_adv,
        seed=args.seed,
        device=args.device,
        use_cuda_graph=not args.no_cuda_graph,
    )
    summary, received_signal = _train_until_stop_signal(cfg)

    if args.out_dir:
        out_path = Path(args.out_dir) / "summary.json"
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(summary, indent=2))
    if summary["stopped_early"]:
        print(
            f"Training paused at iter {summary['completed_iteration']}/{cfg.iterations} in {summary['total_sec']:.1f}s",
            flush=True,
        )
        assert received_signal is not None
        sys.exit(128 + received_signal)
    print(
        f"Training complete in {summary['total_sec']:.1f}s | "
        f"traversals={summary['total_traversals']:,} | nodes={summary['total_nodes']:,} | "
        f"strat_loss={summary['final_strat_loss']:.4f}"
    )
    if args.out_dir:
        print(f"Saved checkpoints & summary to {args.out_dir}")


def configure_train_parser(p_tr: argparse.ArgumentParser, default_dev: str) -> None:
    p_tr.add_argument("--iters", type=positive_int, default=30)
    p_tr.add_argument("--traversals", type=positive_int, default=2048)
    p_tr.add_argument("--traversal-batch", type=positive_int, default=512)
    p_tr.add_argument("--adv-steps", type=positive_int, default=1000)
    p_tr.add_argument("--strat-steps", type=positive_int, default=2500)
    p_tr.add_argument("--batch-size", type=positive_int, default=2048)
    p_tr.add_argument("--hidden-dim", type=positive_int, default=384)
    p_tr.add_argument("--card-embed-dim", type=positive_int, default=64)
    p_tr.add_argument("--num-blocks", type=positive_int, default=4)
    p_tr.add_argument("--lr", type=positive_float, default=1e-3)
    p_tr.add_argument("--min-lr-ratio", type=unit_interval_float, default=0.01)
    p_tr.add_argument("--stack-mode", choices=["variable", "fixed"], default="variable")
    p_tr.add_argument("--min-stack-bb", type=stack_bb_float, default=15.0)
    p_tr.add_argument("--max-stack-bb", type=stack_bb_float, default=400.0)
    p_tr.add_argument(
        "--buf-cap", type=positive_int, default=3_600_000, help="Reservoir buffer capacity"
    )
    p_tr.add_argument(
        "--max-nodes", type=positive_int, default=384, help="Max external-sampling nodes per hand"
    )
    p_tr.add_argument(
        "--chance-branches",
        type=int,
        choices=[1, 2],
        default=None,
        help="Flop boards averaged per preflop->flop transition (native default: 2)",
    )
    p_tr.add_argument(
        "--turn-chance-branches",
        type=int,
        choices=[1, 2],
        default=1,
        help="River cards averaged per turn->river transition (native default: 1)",
    )
    p_tr.add_argument(
        "--open-limp-pct",
        type=percent_int,
        default=None,
        help="Percent of deals allowing non-SB open-limps during training (native default: 20)",
    )
    p_tr.add_argument(
        "--sizing-jitter-pct",
        type=percent_int,
        default=0,
        help="Percent of deals using continuous off-tree bet-size jitter",
    )
    p_tr.add_argument(
        "--reservoir-strat",
        choices=["v6", "v7", "v8"],
        default=None,
        help="Stratified reservoir bucketing profile (default: v6=5-bucket; v7=7-bucket; v8=8-bucket w/ multiway postflop)",
    )
    p_tr.add_argument(
        "--resume-from",
        default=None,
        help="Optional checkpoint .pt to warm-seed continuation training",
    )
    p_tr.add_argument(
        "--resume-warm-passes",
        type=non_negative_int,
        default=6,
        help="Warm-fill traversal passes when resuming",
    )
    p_tr.add_argument(
        "--resume-state", default=None, help="Path to train_state.pt for exact lossless resumption"
    )
    p_tr.add_argument(
        "--auto-resume", action="store_true", help="Resume from <out-dir>/train_state.pt if present"
    )
    p_tr.add_argument(
        "--save-state-every",
        type=non_negative_int,
        default=0,
        help="Persist full resumable train_state.pt every N iterations",
    )
    p_tr.add_argument("--adv-weight-power", type=non_negative_float, default=1.0)
    p_tr.add_argument("--strat-weight-power", type=non_negative_float, default=2.0)
    p_tr.add_argument(
        "--no-weighted-reservoir", action="store_true", help="Use uniform Vitter R reservoir"
    )
    p_tr.add_argument(
        "--no-stratified-reservoir",
        action="store_true",
        help="Disable per-street stratified reservoirs",
    )
    p_tr.add_argument(
        "--no-normalize-adv", action="store_true", help="Disable pot+stack infoset regret scaling"
    )
    p_tr.add_argument("--no-amp", action="store_true", help="Disable BF16 mixed-precision training")
    p_tr.add_argument(
        "--no-native", action="store_true", help="Disable C++/OpenMP traversal accelerator"
    )
    p_tr.add_argument("--warm-start-adv", action="store_true")
    p_tr.add_argument("--no-cuda-graph", action="store_true")
    p_tr.add_argument("--seed", type=non_negative_int, default=42)
    p_tr.add_argument("--device", default=default_dev)
    p_tr.add_argument("--out-dir", default="runs/default")
    p_tr.add_argument("--save-every", type=positive_int, default=10)
    p_tr.add_argument("--sdcfr-snapshot-every", type=non_negative_int, default=0)
    p_tr.add_argument("--sdcfr-max-snapshots", type=positive_int, default=24)
    p_tr.set_defaults(func=_cmd_train)


def _cmd_refine(args: argparse.Namespace) -> None:
    cfg = Refinement(
        traversals=args.traversals,
        batch_size=args.batch_size,
        seed=args.seed,
        lr=args.lr,
        kl_weight=args.kl_weight,
        mode=args.mode,
        preflop_weight=args.preflop_weight,
        adversaries=tuple(args.adversary or ()),
        defense_weight=args.defense_weight,
        prox_weight=args.prox_weight,
        self_play_floor=args.self_play_floor,
        hu_pct=args.hu_pct,
        shorthanded_pct=args.shorthanded_pct,
        min_stack_bb=args.min_stack_bb,
        max_stack_bb=args.max_stack_bb,
        sizing_jitter_pct=args.sizing_jitter_pct,
    )
    samples = refine_strategy(args.checkpoint, args.out, cfg, args.device)
    print(f"Refined {samples:,} decisions from {args.checkpoint} -> {args.out}")


def _cmd_equilibrium(args: argparse.Namespace) -> None:
    cfg = EquilibriumConfig(
        rounds=args.rounds,
        attack_traversals=args.attack_traversals,
        defend_traversals=args.defend_traversals,
        hu_attack_traversals=args.hu_attack_traversals,
        hu_defend_traversals=args.hu_defend_traversals,
        shorthanded_attack_traversals=args.shorthanded_attack_traversals,
        shorthanded_defend_traversals=args.shorthanded_defend_traversals,
        batch_size=args.batch_size,
        lr=args.lr,
        lr_decay=args.lr_decay,
        attack_kl_weight=args.attack_kl_weight,
        kl_base=args.kl_base,
        kl_step=args.kl_step,
        hu_kl_warmup=args.hu_kl_warmup,
        shorthanded_kl_warmup=args.shorthanded_kl_warmup,
        prox_weight=args.prox_weight,
        self_play_floor=args.self_play_floor,
        hu_pct=args.hu_pct,
        shorthanded_pct=args.shorthanded_pct,
        min_stack_bb=args.min_stack_bb,
        max_stack_bb=args.max_stack_bb,
        sizing_jitter_pct=args.sizing_jitter_pct,
        seed=args.seed,
    )
    latest = run_equilibrium(
        args.checkpoint,
        args.out_dir,
        cfg,
        args.device,
        on_round=lambda r, a_n, d_n: print(
            f"round {r}/{cfg.rounds} | attack_samples={a_n:,} | defend_samples={d_n:,}",
            flush=True,
        ),
    )
    print(f"Equilibrium blueprint saved to {latest}")


def _cmd_expand_checkpoint(args: argparse.Namespace) -> None:
    old_dim, new_dim = expand_checkpoint_features(args.checkpoint, args.out)
    print(f"Expanded {args.checkpoint} ({old_dim} -> {new_dim} features) -> {args.out}")


def configure_refine_parser(refine: argparse.ArgumentParser, default_dev: str) -> None:
    refine.add_argument("--checkpoint", type=Path, required=True)
    refine.add_argument("--out", type=Path, required=True)
    refine.add_argument(
        "--mode",
        choices=["self-play", "response", "home-game", "attack", "defend"],
        default="self-play",
    )
    refine.add_argument(
        "--adversary",
        action="append",
        help="Frozen challenger checkpoint for --mode defend (repeat for a challenger pool)",
    )
    refine.add_argument(
        "--defense-weight",
        type=unit_interval_float,
        default=1.0,
        help="Fraction of the learned defense to mix into the starting weights",
    )
    refine.add_argument("--preflop-weight", type=unit_interval_float, default=0.125)
    refine.add_argument("--batch-size", type=positive_int, default=15_000)
    refine.add_argument("--traversals", type=positive_int, default=2_400_000)
    refine.add_argument("--lr", type=positive_float, default=5e-5)
    refine.add_argument("--kl-weight", type=positive_float, default=0.045)
    refine.add_argument(
        "--prox-weight",
        type=non_negative_float,
        default=0.0,
        help="Proximal KL weight toward the pre-wave policy (Variational KL-MMD)",
    )
    refine.add_argument(
        "--self-play-floor",
        type=unit_interval_float,
        default=0.0,
        help="Minimum self-play wave share during --mode defend",
    )
    refine.add_argument(
        "--hu-pct",
        type=percent_int,
        default=0,
        help="Percentage of deals played heads-up (0..100)",
    )
    refine.add_argument(
        "--shorthanded-pct",
        type=percent_int,
        default=0,
        help="Percentage of deals played 3-to-5-handed (0..100)",
    )
    refine.add_argument("--min-stack-bb", type=stack_bb_float, default=20.0)
    refine.add_argument("--max-stack-bb", type=stack_bb_float, default=200.0)
    refine.add_argument(
        "--sizing-jitter-pct",
        type=percent_int,
        default=0,
        help="Percent of rollout deals using continuous off-tree bet-size jitter",
    )
    refine.add_argument("--seed", type=non_negative_int, default=42)
    refine.add_argument("--device", type=parse_torch_device, default=default_dev)
    refine.set_defaults(func=_cmd_refine)


def configure_equilibrium_parser(eq: argparse.ArgumentParser, default_dev: str) -> None:
    eq.add_argument("--checkpoint", type=Path, required=True)
    eq.add_argument("--out-dir", type=Path, required=True)
    eq.add_argument("--rounds", type=positive_int, default=6)
    eq.add_argument("--attack-traversals", type=positive_int, default=2_400_000)
    eq.add_argument("--defend-traversals", type=positive_int, default=4_200_000)
    eq.add_argument("--hu-attack-traversals", type=non_negative_int, default=0)
    eq.add_argument("--hu-defend-traversals", type=non_negative_int, default=0)
    eq.add_argument("--shorthanded-attack-traversals", type=non_negative_int, default=0)
    eq.add_argument("--shorthanded-defend-traversals", type=non_negative_int, default=0)
    eq.add_argument("--batch-size", type=positive_int, default=15_000)
    eq.add_argument("--lr", type=positive_float, default=5e-5)
    eq.add_argument("--lr-decay", type=unit_interval_float, default=0.90)
    eq.add_argument("--attack-kl-weight", type=positive_float, default=0.009)
    eq.add_argument("--kl-base", type=positive_float, default=0.025)
    eq.add_argument("--kl-step", type=non_negative_float, default=0.003)
    eq.add_argument("--hu-kl-warmup", type=positive_float, default=0.005)
    eq.add_argument("--shorthanded-kl-warmup", type=positive_float, default=0.005)
    eq.add_argument("--prox-weight", type=non_negative_float, default=0.15)
    eq.add_argument("--self-play-floor", type=unit_interval_float, default=0.35)
    eq.add_argument("--hu-pct", type=percent_int, default=0)
    eq.add_argument("--shorthanded-pct", type=percent_int, default=0)
    eq.add_argument("--min-stack-bb", type=stack_bb_float, default=20.0)
    eq.add_argument("--max-stack-bb", type=stack_bb_float, default=200.0)
    eq.add_argument(
        "--sizing-jitter-pct",
        type=percent_int,
        default=25,
        help="Percent of rollout deals using continuous off-tree bet-size jitter",
    )
    eq.add_argument("--seed", type=non_negative_int, default=51_000)
    eq.add_argument("--device", type=parse_torch_device, default=default_dev)
    eq.set_defaults(func=_cmd_equilibrium)


def configure_expand_parser(expand: argparse.ArgumentParser) -> None:
    expand.add_argument("--checkpoint", type=Path, required=True)
    expand.add_argument("--out", type=Path, required=True)
    expand.set_defaults(func=_cmd_expand_checkpoint)
