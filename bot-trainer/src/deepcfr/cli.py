"""CLI entrypoint for Deep CFR (arXiv:1811.00164) & GPU-CFR (arXiv:2609.11923)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch

from deepcfr.arena import (
    PolicyConcretePlayer,
    SubprocessEnginePlayer,
    benchmark_external_engine,
    play_duplicate_match,
)
from deepcfr.cli_args import (
    non_negative_int,
    parse_offtree_pools_arg,
    parse_opponents_arg,
    parse_torch_device,
    positive_int,
    prob_cutoff_float,
    stack_bb_float,
)
from deepcfr.cli_pbs import register_pbs_subcommands
from deepcfr.cli_rnad import register_rnad_subcommands
from deepcfr.cli_train import (
    configure_equilibrium_parser,
    configure_expand_parser,
    configure_refine_parser,
    configure_train_parser,
)
from deepcfr.evaluator import (
    NeuralAgent,
    evaluate_agents_head_to_head,
    evaluate_duplicate_6max,
    evaluate_multiway_lbr_probe,
)
from deepcfr.export import export_policy_dcp
from deepcfr.games.nlhe6max_state import StackMode
from deepcfr.gpu_cfr import GpuCfrSolver, compile_leduc, compute_exploitability
from deepcfr.offtree_eval import (
    DetailedEvalResult,
    NeuralConcreteAgent,
    evaluate_concrete_h2h,
    evaluate_offtree_pool,
)
from deepcfr.policy import DeepCFRPolicy, load_policy
from deepcfr.preflop_bench import evaluate_acevedo_preflop
from deepcfr.serve import run_serve_loop
from deepcfr.trainer_leduc import LeducDeepCFRConfig, train_deep_cfr_leduc


def _cmd_leduc_verify(args: argparse.Namespace) -> None:
    device = args.device
    game = compile_leduc(device)
    print(
        f"Compiled Leduc Hold'em on {device}: {game.num_nodes} nodes, {game.num_infosets} infosets, {game.num_ia} (I,a) pairs"
    )

    s_eager = GpuCfrSolver(game)
    st_eager = s_eager.solve(args.cfr_iters, use_cuda_graph=False)
    exp_eager = compute_exploitability(game, s_eager.average_strategy_ia())
    print(
        f"[GPU-CFR Eager]      {st_eager.iterations} iters in {st_eager.elapsed_sec:.3f}s "
        f"({st_eager.iters_per_sec:,.0f} it/s) | exp={exp_eager.exploitability:.6f} | gv_p0={exp_eager.game_value_p0:.5f}"
    )

    if device == "cuda" and torch.cuda.is_available():  # cuda-only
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
    print(
        f"[Deep CFR Final] exploitability={res.final_exploitability:.4f} | gv_p0={res.final_game_value_p0:.5f}"
    )


def _cmd_eval(args: argparse.Namespace) -> None:
    policy, meta = load_policy(args.blueprint, device=args.device, mode=args.mode)
    print(
        f"Loaded {args.blueprint} (iter={meta.iteration}, mode={args.mode}, device={args.device})"
    )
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
            f"top1={rep.overall_top1 * 100:.1f}% | allin_freq={rep.overall_allin_freq * 100:.2f}%"
        )
        if args.verbose:
            for s in rep.spots:
                print(
                    f"    {s.chart_key:16s}: L1={s.mean_l1:.3f} | top1={s.top1_agreement * 100:5.1f}% | "
                    f"VPIP bot={s.bot_vpip * 100:4.1f}% vs ref={s.ref_vpip * 100:4.1f}% | jam={s.bot_allin_freq * 100:4.1f}%"
                )


def _pool_result_json(res: DetailedEvalResult) -> dict[str, float | int | str]:
    return {
        "hands": res.hands_played,
        "mbb": res.mbb_per_hand,
        "ci95": res.ci95_mbb,
        "bb_mbb": res.bb_seat_mbb,
        "stack_desc": res.stack_desc,
    }


def _offtree_pool_reports(
    args: argparse.Namespace, hero: NeuralConcreteAgent
) -> dict[str, dict[str, float | int | str]]:
    pools_out: dict[str, dict[str, float | int | str]] = {}
    for pool in args.pools:
        res = evaluate_offtree_pool(
            hero,
            pool,
            num_deals=args.deals,
            stack_mode=args.stack_mode,
            min_stack_bb=args.min_stack_bb,
            max_stack_bb=args.max_stack_bb,
            seed=args.seed,
        )
        print(
            f"  vs {res.opponent_name:17s} ({res.hands_played:5d} hands, {res.stack_desc}): "
            f"{res.mbb_per_hand:+8.1f} +/- {res.ci95_mbb:6.1f} mbb/h | BB={res.bb_seat_mbb:+8.1f}"
        )
        pools_out[pool] = _pool_result_json(res)

    if args.short_stack_deals > 0:
        res_short = evaluate_offtree_pool(
            hero,
            "home_game_mix",
            num_deals=args.short_stack_deals,
            stack_mode="variable",
            min_stack_bb=5.0,
            max_stack_bb=15.0,
            seed=args.seed + 555,
        )
        print(
            f"  vs home_game_mix     ({res_short.hands_played:5d} hands, {res_short.stack_desc}): "
            f"{res_short.mbb_per_hand:+8.1f} +/- {res_short.ci95_mbb:6.1f} mbb/h | BB={res_short.bb_seat_mbb:+8.1f}"
        )
        pools_out["home_game_short_5_15"] = _pool_result_json(res_short)
    return pools_out


def _offtree_h2h_report(
    args: argparse.Namespace, hero: NeuralConcreteAgent, baseline: str
) -> dict[str, dict[str, float | int]]:
    base_pol, base_meta = load_policy(baseline, device=args.device, mode="strategy")
    base_agent = NeuralConcreteAgent(base_pol, prob_cutoff=args.prob_cutoff)
    print(f"  Concrete H2H vs {baseline} (iter={base_meta.iteration}):")
    h2h_out: dict[str, dict[str, float | int]] = {}
    h2h_specs: list[tuple[str, StackMode, float, float, int]] = [
        ("fixed_100bb", "fixed", 20.0, 200.0, args.h2h_deals),
        ("var_20_200bb", "variable", 20.0, 200.0, args.h2h_deals),
        ("short_5_15bb", "variable", 5.0, 15.0, args.short_stack_deals),
    ]
    for idx, (label, sm, smin, smax, n_deals) in enumerate(h2h_specs):
        if n_deals <= 0:
            continue
        r1, r2, avg_mbb, avg_ci = evaluate_concrete_h2h(
            hero,
            base_agent,
            opponent_name=label,
            num_deals=n_deals,
            stack_mode=sm,
            min_stack_bb=smin,
            max_stack_bb=smax,
            seed=args.seed + 3000 * (idx + 1),
        )
        print(
            f"    {label:14s} ({r1.hands_played + r2.hands_played:5d} hands): "
            f"avg={avg_mbb:+7.1f} +/- {avg_ci:5.1f} mbb/h "
            f"(1v5={r1.mbb_per_hand:+7.1f} +/- {r1.ci95_mbb:5.1f}, "
            f"5v1={r2.mbb_per_hand:+7.1f}, BB_1v5={r1.bb_seat_mbb:+7.1f})"
        )
        h2h_out[label] = {
            "hands": r1.hands_played + r2.hands_played,
            "avg_mbb": avg_mbb,
            "avg_ci95": avg_ci,
            "mbb_1v5": r1.mbb_per_hand,
            "ci95_mbb_1v5": r1.ci95_mbb,
            "mbb_5v1": r2.mbb_per_hand,
            "bb_1v5": r1.bb_seat_mbb,
        }
    return h2h_out


def _acevedo_report(
    ranges_path: Path, policy: DeepCFRPolicy, *, verbose: bool
) -> dict[str, object]:
    if not ranges_path.exists():
        raise FileNotFoundError(f"ranges JSON not found: {ranges_path}")
    rep = evaluate_acevedo_preflop(policy.predict_batch, ranges_path)
    print(
        f"  Acevedo MPT 100bb preflop ({len(rep.spots)} spots): "
        f"mean_L1={rep.overall_l1:.3f} | top1={rep.overall_top1 * 100:.1f}% | "
        f"allin_freq={rep.overall_allin_freq * 100:.2f}%"
    )
    if verbose:
        for s in rep.spots:
            print(
                f"    {s.chart_key:16s}: L1={s.mean_l1:.3f} | top1={s.top1_agreement * 100:5.1f}% | "
                f"VPIP bot={s.bot_vpip * 100:4.1f}% vs ref={s.ref_vpip * 100:4.1f}% | jam={s.bot_allin_freq * 100:4.1f}%"
            )
    return {
        "mean_l1": rep.overall_l1,
        "top1": rep.overall_top1,
        "allin_freq": rep.overall_allin_freq,
        "spots": {
            s.chart_key: {
                "l1": s.mean_l1,
                "top1": s.top1_agreement,
                "bot_vpip": s.bot_vpip,
                "ref_vpip": s.ref_vpip,
                "jam": s.bot_allin_freq,
            }
            for s in rep.spots
        },
    }


def _cmd_eval_offtree(args: argparse.Namespace) -> None:
    if args.min_stack_bb < 2.0 or args.min_stack_bb > args.max_stack_bb:
        raise ValueError(
            f"Expected 2.0 <= --min-stack-bb <= --max-stack-bb, got {args.min_stack_bb}..{args.max_stack_bb}"
        )
    policy, meta = load_policy(args.blueprint, device=args.device, mode=args.mode)
    hero = NeuralConcreteAgent(policy, prob_cutoff=args.prob_cutoff)
    print(
        f"Concrete off-tree eval: {args.blueprint} (iter={meta.iteration}, mode={args.mode}, "
        f"cutoff={args.prob_cutoff:.2f}, device={args.device})"
    )

    report: dict[str, object] = {
        "blueprint": str(args.blueprint),
        "iteration": meta.iteration,
        "prob_cutoff": args.prob_cutoff,
        "pools": _offtree_pool_reports(args, hero),
        "h2h": _offtree_h2h_report(args, hero, args.baseline) if args.baseline else {},
    }
    if args.ranges_json:
        report["acevedo"] = _acevedo_report(Path(args.ranges_json), policy, verbose=args.verbose)

    if args.out_json:
        out_p = Path(args.out_json)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(report, indent=2))
        print(f"Saved JSON report to {out_p}")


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
                    f"top1={preflop.overall_top1 * 100:.1f}% | allin_freq={preflop.overall_allin_freq * 100:.2f}%"
                )


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="deepcfr", description="GPU Deep CFR & GPU-CFR Poker AI")
    sub = parser.add_subparsers(dest="command", required=True)
    default_dev = "cuda" if torch.cuda.is_available() else "cpu"

    p_lv = sub.add_parser(
        "leduc-verify", help="Verify GPU-CFR (2609.11923) and Deep CFR (1811.00164) on Leduc"
    )
    p_lv.add_argument("--device", default=default_dev)
    p_lv.add_argument("--cfr-iters", type=positive_int, default=2000)
    p_lv.add_argument("--deep-iters", type=positive_int, default=60)
    p_lv.add_argument("--traversals", type=positive_int, default=1000)
    p_lv.add_argument("--adv-steps", type=positive_int, default=600)
    p_lv.add_argument("--strat-steps", type=positive_int, default=1500)
    p_lv.set_defaults(func=_cmd_leduc_verify)

    p_tr = sub.add_parser("train", help="Train 6-max variable-stack NLHE Deep CFR bot on GPU")
    configure_train_parser(p_tr, default_dev)

    refine = sub.add_parser("refine", help="Refine a checkpoint or train a response")
    configure_refine_parser(refine, default_dev)

    eq = sub.add_parser(
        "equilibrium", help="Run iterated Variational KL-MMD PSRO against a growing challenger pool"
    )
    configure_equilibrium_parser(eq, default_dev)

    expand = sub.add_parser(
        "expand-checkpoint", help="Zero-pad an older checkpoint to the current feature layout"
    )
    configure_expand_parser(expand)

    p_ev = sub.add_parser(
        "eval", help="Evaluate trained checkpoint vs recreational bots, LBR & Acevedo MPT"
    )
    p_ev.add_argument("--blueprint", required=True)
    p_ev.add_argument(
        "--opponents",
        type=parse_opponents_arg,
        default="random,station,nit,maniac,tag_rec,mixed",
    )
    p_ev.add_argument("--deals", type=positive_int, default=200)
    p_ev.add_argument("--lbr-deals", type=non_negative_int, default=60)
    p_ev.add_argument("--stack-mode", choices=["variable", "fixed"], default="variable")
    p_ev.add_argument("--mode", choices=["strategy", "advantage"], default="strategy")
    p_ev.add_argument("--ranges-json", default="../src/backend/learn-ranges.json")
    p_ev.add_argument("--seed", type=non_negative_int, default=123)
    p_ev.add_argument("--device", default=default_dev)
    p_ev.add_argument("--verbose", action="store_true")
    p_ev.set_defaults(func=_cmd_eval)

    p_eo = sub.add_parser(
        "eval-offtree", help="GPU-batched concrete off-tree, short-stack, and H2H evaluation"
    )
    p_eo.add_argument("--blueprint", required=True)
    p_eo.add_argument(
        "--pools",
        type=parse_offtree_pools_arg,
        default="limp_trapper,offtree_preflop,offtree_postflop,donk_multiway,concrete_station,home_game_mix",
    )
    p_eo.add_argument("--deals", type=positive_int, default=500)
    p_eo.add_argument("--short-stack-deals", type=non_negative_int, default=500)
    p_eo.add_argument("--stack-mode", choices=["variable", "fixed"], default="variable")
    p_eo.add_argument("--min-stack-bb", type=stack_bb_float, default=20.0)
    p_eo.add_argument("--max-stack-bb", type=stack_bb_float, default=200.0)
    p_eo.add_argument(
        "--baseline", default=None, help="Optional baseline checkpoint for concrete H2H"
    )
    p_eo.add_argument("--h2h-deals", type=non_negative_int, default=1000)
    p_eo.add_argument("--prob-cutoff", type=prob_cutoff_float, default=0.12)
    p_eo.add_argument("--mode", choices=["strategy", "advantage"], default="strategy")
    p_eo.add_argument("--ranges-json", default="../src/backend/learn-ranges.json")
    p_eo.add_argument("--seed", type=non_negative_int, default=123)
    p_eo.add_argument("--device", default=default_dev)
    p_eo.add_argument("--out-json", default=None)
    p_eo.add_argument("--verbose", action="store_true")
    p_eo.set_defaults(func=_cmd_eval_offtree)

    p_sv = sub.add_parser("serve", help="Run stateless JSON-lines bot server for Pluton Poker")
    p_sv.add_argument("--blueprint", required=True)
    p_sv.add_argument("--device", default="cpu")
    p_sv.set_defaults(func=_cmd_serve)

    p_ex = sub.add_parser(
        "export", help="Export strategy network checkpoint to compact .dcp format"
    )
    p_ex.add_argument("--checkpoint", required=True)
    p_ex.add_argument("--out", required=True)
    p_ex.set_defaults(func=_cmd_export)

    p_vc = sub.add_parser(
        "vs-ckpt", help="Fast GPU-batched duplicate 6-max H2H between two checkpoints"
    )
    p_vc.add_argument("--a", required=True, help="Candidate Deep CFR .pt checkpoint")
    p_vc.add_argument("--b", required=True, help="Baseline Deep CFR .pt checkpoint")
    p_vc.add_argument("--mode-a", choices=["strategy", "advantage"], default="strategy")
    p_vc.add_argument("--mode-b", choices=["strategy", "advantage"], default="strategy")
    p_vc.add_argument("--deals", type=positive_int, default=500)
    p_vc.add_argument("--stack-mode", choices=["variable", "fixed"], default="variable")
    p_vc.add_argument("--seed", type=non_negative_int, default=123)
    p_vc.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_vc.set_defaults(func=_cmd_vs_ckpt)

    p_vs = sub.add_parser(
        "vs-engine", help="Duplicate 6-max head-to-head benchmark vs noregrets serve"
    )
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

    register_pbs_subcommands(sub.add_parser, default_dev)
    register_rnad_subcommands(sub.add_parser, default_dev)

    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
