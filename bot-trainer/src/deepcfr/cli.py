"""CLI entrypoint for Deep CFR (arXiv:1811.00164) & GPU-CFR (arXiv:2609.11923)."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import torch

from deepcfr.arena import (
    PolicyConcretePlayer,
    SubprocessEnginePlayer,
    benchmark_external_engine,
    play_duplicate_match,
)
from deepcfr.evaluator import (
    NeuralAgent,
    OpponentPoolName,
    evaluate_agents_head_to_head,
    evaluate_duplicate_6max,
    evaluate_multiway_lbr_probe,
    parse_opponent_pool_name,
)
from deepcfr.export import export_policy_dcp
from deepcfr.games.nlhe6max import BIG_BLIND
from deepcfr.gpu_cfr import GpuCfrSolver, compile_leduc, compute_exploitability
from deepcfr.preflop_bench import evaluate_acevedo_preflop
from deepcfr.serve import run_serve_loop
from deepcfr.trainer_leduc import LeducDeepCFRConfig, train_deep_cfr_leduc
from deepcfr.trainer_nlhe import (
    DistilledCheckpoints,
    NLHETrainConfig,
    NativeTraversal,
    PythonTraversal,
    StandardCheckpoints,
    StoragePlan,
    StratifiedReservoir,
    TraversalBackend,
    UniformReservoir,
    load_policy,
    train_deep_cfr_nlhe,
)


def _cmd_leduc_verify(args: argparse.Namespace) -> None:
    device = args.device
    game = compile_leduc(device)
    print(f"Compiled Leduc Hold'em on {device}: {game.num_nodes} nodes, {game.num_infosets} infosets, {game.num_ia} (I,a) pairs")

    s_eager = GpuCfrSolver(game)
    st_eager = s_eager.solve(args.cfr_iters, use_cuda_graph=False)
    exp_eager = compute_exploitability(game, s_eager.average_strategy_ia())
    print(
        f"[GPU-CFR Eager]      {st_eager.iterations} iters in {st_eager.elapsed_sec:.3f}s "
        f"({st_eager.iters_per_sec:,.0f} it/s) | exp={exp_eager.exploitability:.6f} | gv_p0={exp_eager.game_value_p0:.5f}"
    )

    if device == "cuda" and torch.cuda.is_available():
        s_graph = GpuCfrSolver(game)
        st_graph = s_graph.solve(args.cfr_iters, use_cuda_graph=True, steps_per_graph=50)
        exp_graph = compute_exploitability(game, s_graph.average_strategy_ia())
        speedup = st_graph.iters_per_sec / max(st_eager.iters_per_sec, 1e-9)
        print(
            f"[GPU-CFR CUDA Graph] {st_graph.iterations} iters in {st_graph.elapsed_sec:.3f}s "
            f"({st_graph.iters_per_sec:,.0f} it/s, {speedup:.2f}x) | exp={exp_graph.exploitability:.6f} | gv_p0={exp_graph.game_value_p0:.5f}"
        )

    cfg = LeducDeepCFRConfig(
        iterations=args.deep_iters,
        traversals_per_iter=args.traversals,
        adv_train_steps=args.adv_steps,
        strat_train_steps=args.strat_steps,
        batch_size=512,
        lr=1e-3,
        device=device,
        use_cuda_graph=(device == "cuda"),
    )
    res = train_deep_cfr_leduc(cfg, compiled=game, eval_every=max(1, args.deep_iters // 4))
    for pt in res.history:
        print(
            f"  [Deep CFR Leduc] iter={pt.iteration:3d} | "
            f"exploitability={pt.exploitability:.4f} | adv_loss={pt.adv_loss:.3f}"
        )
    print(f"[Deep CFR Final] exploitability={res.final_exploitability:.4f} | gv_p0={res.final_game_value_p0:.5f}")


def _validate_weight_power_for_iters(name: str, power: float, iterations: int) -> None:
    max_f32 = float(torch.finfo(torch.float32).max)
    if iterations > 1 and power * math.log(float(iterations)) > math.log(max_f32):
        raise ValueError(f"--{name} {power} overflows float32 weights for --iters {iterations}")


def _cmd_train(args: argparse.Namespace) -> None:
    _validate_weight_power_for_iters("adv-weight-power", args.adv_weight_power, args.iters)
    _validate_weight_power_for_iters("strat-weight-power", args.strat_weight_power, args.iters)
    if args.min_stack_bb > args.max_stack_bb:
        raise ValueError(
            f"--min-stack-bb ({args.min_stack_bb}) must be <= --max-stack-bb ({args.max_stack_bb})"
        )
    traversal: TraversalBackend
    if args.no_native:
        if args.chance_branches is not None or args.open_limp_pct is not None:
            raise ValueError("--chance-branches and --open-limp-pct require native traversal")
        traversal = PythonTraversal()
    else:
        traversal = NativeTraversal(
            chance_branches=2 if args.chance_branches is None else args.chance_branches,
            open_limp_pct=30 if args.open_limp_pct is None else args.open_limp_pct,
        )
    storage: StoragePlan
    if args.sdcfr_snapshot_every > 0:
        if args.no_stratified_reservoir:
            raise ValueError("--sdcfr-snapshot-every requires stratified reservoirs")
        if not args.out_dir:
            raise ValueError("--sdcfr-snapshot-every requires --out-dir")
        storage = StratifiedReservoir(
            checkpoints=DistilledCheckpoints(
                out_dir=args.out_dir,
                save_every=args.save_every,
                snapshot_every=args.sdcfr_snapshot_every,
                max_snapshots=args.sdcfr_max_snapshots,
            )
        )
    else:
        checkpoints = (
            StandardCheckpoints(out_dir=args.out_dir, save_every=args.save_every)
            if args.out_dir
            else None
        )
        storage = (
            UniformReservoir(checkpoints=checkpoints)
            if args.no_stratified_reservoir
            else StratifiedReservoir(checkpoints=checkpoints)
        )
    if args.resume_from is not None and not args.resume_from.strip():
        raise ValueError("--resume-from must be a non-empty checkpoint path")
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
        resume_from=args.resume_from,
        resume_warm_passes=args.resume_warm_passes,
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

    def on_iter(log: dict) -> None:
        print(
            f"iter {log['iter']:4d}/{cfg.iterations} | "
            f"trav={log['trav_sec']:.2f}s ({log['nodes_per_sec']:,.0f} nodes/s) | "
            f"train={log['train_sec']:.2f}s | "
            f"buf(V/Pi)={log['adv_buf']:,}/{log['strat_buf']:,} | "
            f"adv_loss={log['adv_loss']:.3f}",
            flush=True,
        )

    policy, summary = train_deep_cfr_nlhe(cfg, on_iter=on_iter)
    print(
        f"Training complete in {summary['total_sec']:.1f}s | "
        f"traversals={summary['total_traversals']:,} | nodes={summary['total_nodes']:,} | "
        f"strat_loss={summary['final_strat_loss']:.4f}"
    )

    if args.out_dir:
        out_path = Path(args.out_dir) / "summary.json"
        out_path.write_text(json.dumps(summary, indent=2))
        print(f"Saved checkpoints & summary to {args.out_dir}")


def _cmd_eval(args: argparse.Namespace) -> None:
    policy, meta = load_policy(args.blueprint, device=args.device, mode=args.mode)
    print(f"Loaded {args.blueprint} (iter={meta.iteration}, mode={args.mode}, device={args.device})")
    hero = NeuralAgent(policy)

    for opp in args.opponents:
        res = evaluate_duplicate_6max(
            hero,
            opp,
            num_deals=args.deals,
            stack_mode=args.stack_mode,
            seed=args.seed,
        )
        print(
            f"  vs {res.opponent_name:10s} ({res.hands_played:5d} dup hands, {res.stack_mode}): "
            f"{res.mbb_per_hand:+8.1f} +/- {res.ci95_mbb:6.1f} mbb/hand"
        )

    if args.lbr_deals > 0:
        lbr = evaluate_multiway_lbr_probe(
            policy,
            num_deals=args.lbr_deals,
            stack_mode=args.stack_mode,
            seed=args.seed + 77,
        )
        print(
            f"  {lbr.opponent_name:13s} ({lbr.hands_played:5d} dup hands, {lbr.stack_mode}): "
            f"{lbr.mbb_per_hand:+8.1f} +/- {lbr.ci95_mbb:6.1f} mbb/hand (lower = less exploitable)"
        )

    if args.ranges_json:
        ranges_path = Path(args.ranges_json)
        if not ranges_path.exists():
            raise FileNotFoundError(f"ranges JSON not found: {ranges_path}")
        rep = evaluate_acevedo_preflop(policy.predict_batch, ranges_path)
        print(
            f"  Acevedo MPT 100bb preflop ({len(rep.spots)} spots): "
            f"mean_L1={rep.overall_l1:.3f} (0=exact, 2=opp) | "
            f"top1={rep.overall_top1*100:.1f}% | allin_freq={rep.overall_allin_freq*100:.2f}%"
        )
        if args.verbose:
            for s in rep.spots:
                print(
                    f"    {s.chart_key:16s}: L1={s.mean_l1:.3f} | top1={s.top1_agreement*100:5.1f}% | "
                    f"VPIP bot={s.bot_vpip*100:4.1f}% vs ref={s.ref_vpip*100:4.1f}% | jam={s.bot_allin_freq*100:4.1f}%"
                )


def _cmd_serve(args: argparse.Namespace) -> None:
    run_serve_loop(args.blueprint, device=args.device)


def _cmd_export(args: argparse.Namespace) -> None:
    out = export_policy_dcp(args.checkpoint, args.out)
    size_mb = out.stat().st_size / (1024 * 1024)
    print(f"Exported {args.checkpoint} -> {out} ({size_mb:.2f} MB)")


def _cmd_vs_ckpt(args: argparse.Namespace) -> None:
    pol_a, meta_a = load_policy(args.a, device=args.device, mode=args.mode_a)
    pol_b, meta_b = load_policy(args.b, device=args.device, mode=args.mode_b)
    agent_a = NeuralAgent(pol_a)
    agent_b = NeuralAgent(pol_b)
    print(
        f"Head-to-head GPU batched: A={args.a} (iter={meta_a.iteration}, {args.mode_a}) "
        f"vs B={args.b} (iter={meta_b.iteration}, {args.mode_b})"
    )
    r1 = evaluate_agents_head_to_head(
        agent_a,
        agent_b,
        opponent_name="B",
        num_deals=args.deals,
        stack_mode=args.stack_mode,
        seed=args.seed,
    )
    print(
        f"  1 A vs 5 B ({r1.hands_played:5d} dup hands, {r1.stack_mode}): "
        f"{r1.mbb_per_hand:+8.1f} +/- {r1.ci95_mbb:6.1f} mbb/hand"
    )
    r2 = evaluate_agents_head_to_head(
        agent_b,
        agent_a,
        opponent_name="A",
        num_deals=args.deals,
        stack_mode=args.stack_mode,
        seed=args.seed + 1000,
    )
    print(
        f"  1 B vs 5 A ({r2.hands_played:5d} dup hands, {r2.stack_mode}): "
        f"{r2.mbb_per_hand:+8.1f} +/- {r2.ci95_mbb:6.1f} mbb/hand (negative = A wins)"
    )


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
                    f"top1={preflop.overall_top1*100:.1f}% | allin_freq={preflop.overall_allin_freq*100:.2f}%"
                )


_MAX_INT32 = (1 << 31) - 1
_MAX_STACK_BB = float(_MAX_INT32 // (16 * BIG_BLIND))


def _stack_bb_float(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value) or value <= 0.0 or value > _MAX_STACK_BB:
        raise argparse.ArgumentTypeError(
            f"must be a finite number in (0, {_MAX_STACK_BB:.0f}], got {raw}"
        )
    return value


def _positive_int(raw: str) -> int:
    value = int(raw)
    if value <= 0 or value > _MAX_INT32:
        raise argparse.ArgumentTypeError(f"must be an integer in 1..{_MAX_INT32}, got {raw}")
    return value


def _non_negative_int(raw: str) -> int:
    value = int(raw)
    if value < 0:
        raise argparse.ArgumentTypeError(f"must be a non-negative integer, got {raw}")
    return value


def _percent_int(raw: str) -> int:
    value = int(raw)
    if not (0 <= value <= 100):
        raise argparse.ArgumentTypeError(f"must be an integer in 0..100, got {raw}")
    return value


def _positive_float(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value) or value <= 0.0:
        raise argparse.ArgumentTypeError(f"must be a positive finite number, got {raw}")
    return value


def _non_negative_float(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value) or value < 0.0:
        raise argparse.ArgumentTypeError(f"must be a non-negative finite number, got {raw}")
    return value


def _unit_interval_float(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value) or value <= 0.0 or value > 1.0:
        raise argparse.ArgumentTypeError(f"must be a finite number in (0, 1], got {raw}")
    return value


def _parse_torch_device(raw: str) -> torch.device:
    try:
        dev = torch.device(raw)
    except RuntimeError as exc:
        raise argparse.ArgumentTypeError(f"invalid device {raw!r}: {exc}") from exc
    if dev.type == "cuda" and not torch.cuda.is_available():
        raise argparse.ArgumentTypeError("CUDA device requested but CUDA is not available")
    return dev


def _parse_opponents_arg(raw: str) -> list[OpponentPoolName]:
    opponents: list[OpponentPoolName] = []
    for item in raw.split(","):
        name = item.strip()
        if not name:
            continue
        try:
            opponents.append(parse_opponent_pool_name(name))
        except ValueError as exc:
            raise argparse.ArgumentTypeError(str(exc)) from exc
    return opponents


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="deepcfr", description="GPU Deep CFR & GPU-CFR Poker AI")
    sub = parser.add_subparsers(dest="command", required=True)
    default_dev = "cuda" if torch.cuda.is_available() else "cpu"

    p_lv = sub.add_parser("leduc-verify", help="Verify GPU-CFR (2609.11923) and Deep CFR (1811.00164) on Leduc")
    p_lv.add_argument("--device", default=default_dev)
    p_lv.add_argument("--cfr-iters", type=_positive_int, default=2000)
    p_lv.add_argument("--deep-iters", type=_positive_int, default=60)
    p_lv.add_argument("--traversals", type=_positive_int, default=1000)
    p_lv.add_argument("--adv-steps", type=_positive_int, default=600)
    p_lv.add_argument("--strat-steps", type=_positive_int, default=1500)
    p_lv.set_defaults(func=_cmd_leduc_verify)

    p_tr = sub.add_parser("train", help="Train 6-max variable-stack NLHE Deep CFR bot on GPU")
    p_tr.add_argument("--iters", type=_positive_int, default=30)
    p_tr.add_argument("--traversals", type=_positive_int, default=2048)
    p_tr.add_argument("--traversal-batch", type=_positive_int, default=512)
    p_tr.add_argument("--adv-steps", type=_positive_int, default=1000)
    p_tr.add_argument("--strat-steps", type=_positive_int, default=2500)
    p_tr.add_argument("--batch-size", type=_positive_int, default=2048)
    p_tr.add_argument("--hidden-dim", type=_positive_int, default=384)
    p_tr.add_argument("--card-embed-dim", type=_positive_int, default=64)
    p_tr.add_argument("--num-blocks", type=_positive_int, default=4)
    p_tr.add_argument("--lr", type=_positive_float, default=1e-3)
    p_tr.add_argument("--min-lr-ratio", type=_unit_interval_float, default=0.01)
    p_tr.add_argument("--stack-mode", choices=["variable", "fixed"], default="variable")
    p_tr.add_argument("--min-stack-bb", type=_stack_bb_float, default=15.0)
    p_tr.add_argument("--max-stack-bb", type=_stack_bb_float, default=400.0)
    p_tr.add_argument("--buf-cap", type=_positive_int, default=3_600_000, help="Reservoir buffer capacity")
    p_tr.add_argument("--max-nodes", type=_positive_int, default=384, help="Max external-sampling nodes per hand")
    p_tr.add_argument("--chance-branches", type=int, choices=[1, 2], default=None, help="Flop boards averaged per preflop->flop transition (native default: 2)")
    p_tr.add_argument("--open-limp-pct", type=_percent_int, default=None, help="Percent of deals allowing non-SB open-limps during training (native default: 30)")
    p_tr.add_argument("--resume-from", default=None, help="Optional checkpoint .pt to warm-seed continuation training")
    p_tr.add_argument("--resume-warm-passes", type=_non_negative_int, default=6, help="Warm-fill traversal passes when resuming")
    p_tr.add_argument("--adv-weight-power", type=_non_negative_float, default=1.0)
    p_tr.add_argument("--strat-weight-power", type=_non_negative_float, default=2.0)
    p_tr.add_argument("--no-weighted-reservoir", action="store_true", help="Use uniform Vitter R reservoir")
    p_tr.add_argument("--no-stratified-reservoir", action="store_true", help="Disable per-street stratified reservoirs")
    p_tr.add_argument("--no-normalize-adv", action="store_true", help="Disable pot+stack infoset regret scaling")
    p_tr.add_argument("--no-amp", action="store_true", help="Disable BF16 mixed-precision training")
    p_tr.add_argument("--no-native", action="store_true", help="Disable C++/OpenMP traversal accelerator")
    p_tr.add_argument("--warm-start-adv", action="store_true")
    p_tr.add_argument("--no-cuda-graph", action="store_true")
    p_tr.add_argument("--seed", type=_non_negative_int, default=42)
    p_tr.add_argument("--device", default=default_dev)
    p_tr.add_argument("--out-dir", default="runs/default")
    p_tr.add_argument("--save-every", type=_positive_int, default=10)
    p_tr.add_argument("--sdcfr-snapshot-every", type=_non_negative_int, default=0)
    p_tr.add_argument("--sdcfr-max-snapshots", type=_positive_int, default=24)
    p_tr.set_defaults(func=_cmd_train)

    p_ev = sub.add_parser("eval", help="Evaluate trained checkpoint vs recreational bots, LBR & Acevedo MPT")
    p_ev.add_argument("--blueprint", required=True)
    p_ev.add_argument(
        "--opponents",
        type=_parse_opponents_arg,
        default="random,station,nit,maniac,tag_rec,mixed",
    )
    p_ev.add_argument("--deals", type=_positive_int, default=200)
    p_ev.add_argument("--lbr-deals", type=_non_negative_int, default=60)
    p_ev.add_argument("--stack-mode", choices=["variable", "fixed"], default="variable")
    p_ev.add_argument("--mode", choices=["strategy", "advantage"], default="strategy")
    p_ev.add_argument("--ranges-json", default="../src/backend/learn-ranges.json")
    p_ev.add_argument("--seed", type=_non_negative_int, default=123)
    p_ev.add_argument("--device", default=default_dev)
    p_ev.add_argument("--verbose", action="store_true")
    p_ev.set_defaults(func=_cmd_eval)

    p_sv = sub.add_parser("serve", help="Run stateless JSON-lines bot server for Pluton Poker")
    p_sv.add_argument("--blueprint", required=True)
    p_sv.add_argument("--device", default="cpu")
    p_sv.set_defaults(func=_cmd_serve)

    p_ex = sub.add_parser("export", help="Export strategy network checkpoint to compact .dcp format")
    p_ex.add_argument("--checkpoint", required=True)
    p_ex.add_argument("--out", required=True)
    p_ex.set_defaults(func=_cmd_export)

    p_vc = sub.add_parser("vs-ckpt", help="Fast GPU-batched duplicate 6-max H2H between two checkpoints")
    p_vc.add_argument("--a", required=True, help="Candidate Deep CFR .pt checkpoint")
    p_vc.add_argument("--b", required=True, help="Baseline Deep CFR .pt checkpoint")
    p_vc.add_argument("--mode-a", choices=["strategy", "advantage"], default="strategy")
    p_vc.add_argument("--mode-b", choices=["strategy", "advantage"], default="strategy")
    p_vc.add_argument("--deals", type=_positive_int, default=500)
    p_vc.add_argument("--stack-mode", choices=["variable", "fixed"], default="variable")
    p_vc.add_argument("--seed", type=_non_negative_int, default=123)
    p_vc.add_argument("--device", type=_parse_torch_device, default=default_dev)
    p_vc.set_defaults(func=_cmd_vs_ckpt)

    p_vs = sub.add_parser("vs-engine", help="Duplicate 6-max head-to-head benchmark vs noregrets serve")
    p_vs.add_argument("--blueprint", required=True, help="Deep CFR .pt checkpoint")
    p_vs.add_argument("--engine-bin", required=True, help="Path to external engine binary (e.g. noregrets)")
    p_vs.add_argument("--engine-blueprint", required=True, help="Path to external engine blueprint (e.g. it-800m-r.nrc)")
    p_vs.add_argument("--deals", type=_positive_int, default=100, help="Duplicate deals (x6 hands per direction)")
    p_vs.add_argument("--stack-mode", choices=["fixed", "variable"], default="fixed")
    p_vs.add_argument("--mode", choices=["strategy", "advantage"], default="strategy")
    p_vs.add_argument("--baseline-engine", action="store_true", help="Also run recreational & Acevedo benchmarks on external engine")
    p_vs.add_argument("--ranges-json", default="../src/backend/learn-ranges.json")
    p_vs.add_argument("--seed", type=_non_negative_int, default=123)
    p_vs.add_argument("--device", default=default_dev)
    p_vs.set_defaults(func=_cmd_vs_engine)

    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
