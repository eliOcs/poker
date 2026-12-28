"""CLI subcommands for PBS solvers and counterfactual value networks."""

from __future__ import annotations

import argparse
import time
from collections.abc import Callable
from pathlib import Path

import numpy as np
import torch

from deepcfr.cli_args import non_negative_int, parse_torch_device, positive_float, positive_int
from deepcfr.cli_study import register_study_subcommands
from deepcfr.pbs import (
    FLOP_COMBOS,
    RIVER_COMBOS,
    TURN_COMBOS,
    ReBeLConfig,
    collect_on_policy_pbs,
    flop_exploitability,
    generate_flop_pbs_dataset,
    generate_flop_pbs_dataset_batched,
    generate_preflop_pbs_dataset,
    generate_turn_pbs_dataset,
    generate_turn_pbs_dataset_batched,
    load_flop_cfv_bin,
    load_preflop_cfv_bin,
    load_turn_cfv_bin,
    preflop_exploitability,
    river_exploitability,
    run_rebel_self_play,
    solve_flop_pbs,
    solve_preflop_pbs,
    solve_river_pbs,
    solve_turn_pbs,
    solve_turn_river,
    solve_with_continuous_sizing,
    train_flop_cfv_model,
    train_preflop_cfv_model,
    train_turn_cfv_model,
    turn_exploitability,
)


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


def _cmd_generate_turn_pbs(args: argparse.Namespace) -> None:
    t0 = time.perf_counter()
    if args.spots_per_board > 1:
        path = generate_turn_pbs_dataset_batched(
            args.out,
            num_samples=args.samples,
            spots_per_board=args.spots_per_board,
            iters=args.iters,
            min_spr=args.min_spr,
            max_spr=args.max_spr,
            all_in_frac=args.all_in_frac,
            seed=args.seed,
            device=args.device,
            eval_dtype=torch.float16 if args.fp16 else torch.float32,
            compile_step=args.compile,
        )
    else:
        path = generate_turn_pbs_dataset(
            args.out,
            num_samples=args.samples,
            iters=args.iters,
            min_spr=args.min_spr,
            max_spr=args.max_spr,
            all_in_frac=args.all_in_frac,
            seed=args.seed,
            device=args.device,
        )
    dt = max(time.perf_counter() - t0, 1e-9)
    print(
        f"Generated {args.samples} exact 48-river Turn-End PBSs -> {path} "
        f"in {dt:.1f}s ({args.samples / dt:.2f} pbs/s)"
    )


def _cmd_train_turn_cfv(args: argparse.Namespace) -> None:
    res = train_turn_cfv_model(
        args.dataset,
        args.out_dir,
        epochs=args.epochs,
        batch_size=args.batch_size,
        lr=args.lr,
        compact_hidden=args.compact_hidden,
        emb_dim=args.emb_dim,
        seed=args.seed,
        device=args.device,
    )
    print(f"Trained Turn CFV net | val_mae={res.val_mae_pot * 100:.2f}% pot ({res.bin_path})")


def _cmd_turn_verify(args: argparse.Namespace) -> None:
    rng = np.random.default_rng(args.seed)
    boards = np.stack(
        [np.sort(rng.choice(52, 4, replace=False)) for _ in range(args.batch)], axis=0
    )
    dev = args.device
    spr = torch.from_numpy(
        np.exp(rng.uniform(np.log(0.25), np.log(15.0), size=args.batch)).astype(np.float32)
    ).to(dev)
    r0 = torch.from_numpy(rng.dirichlet(np.ones(TURN_COMBOS), size=args.batch).astype(np.float32))
    r1 = torch.from_numpy(rng.dirichlet(np.ones(TURN_COMBOS), size=args.batch).astype(np.float32))
    leaf_net = load_turn_cfv_bin(args.turn_net)
    t0 = time.perf_counter()
    res = solve_turn_pbs(boards, spr, r0, r1, leaf_net, iters=args.iters, device=dev)
    dt = max(time.perf_counter() - t0, 1e-9)
    expl = turn_exploitability(res, spr, r0, r1, leaf_net)
    zs = ((r0.to(dev) * res.cfv_p0).sum(dim=1) + (r1.to(dev) * res.cfv_p1).sum(dim=1)).abs().max()
    print(
        f"[Turn PBS] batch={args.batch} iters={args.iters} device={dev} "
        f"time={dt:.2f}s ({args.batch / dt:.1f} solves/s) | "
        f"expl mean={float(expl.mean()) * 100:.4f}% max={float(expl.max()) * 100:.4f}% pot | "
        f"zs_err={float(zs):.2e}"
    )


def _cmd_turn_river_verify(args: argparse.Namespace) -> None:
    rng = np.random.default_rng(args.seed)
    expl: list[float] = []
    t0 = time.perf_counter()
    for _ in range(args.batch):
        board = np.sort(rng.choice(52, 4, replace=False)).astype(np.int32)
        spr = float(np.exp(rng.uniform(np.log(0.25), np.log(15.0))))
        r0, r1 = (
            torch.from_numpy(rng.dirichlet(np.ones(TURN_COMBOS))).to(args.device, torch.float32)
            for _ in range(2)
        )
        expl.append(solve_turn_river(board, spr, r0, r1, iters=args.iters).exploitability)
    dt = time.perf_counter() - t0
    print(
        f"[Turn+river] spots={args.batch} iters={args.iters} device={args.device} "
        f"time={dt / args.batch:.1f}s/spot | "
        f"expl mean={np.mean(expl) * 100:.4f}% max={max(expl) * 100:.4f}% pot"
    )


def _cmd_generate_flop_pbs(args: argparse.Namespace) -> None:
    t0 = time.perf_counter()
    if args.spots_per_board > 1:
        path = generate_flop_pbs_dataset_batched(
            args.out,
            args.turn_net,
            num_samples=args.samples,
            spots_per_board=args.spots_per_board,
            iters=args.iters,
            min_spr=args.min_spr,
            max_spr=args.max_spr,
            all_in_frac=args.all_in_frac,
            seed=args.seed,
            device=args.device,
            eval_dtype=torch.float16 if args.fp16 else torch.float32,
            compile_step=args.compile,
        )
    else:
        path = generate_flop_pbs_dataset(
            args.out,
            args.turn_net,
            num_samples=args.samples,
            iters=args.iters,
            min_spr=args.min_spr,
            max_spr=args.max_spr,
            all_in_frac=args.all_in_frac,
            seed=args.seed,
            device=args.device,
        )
    dt = max(time.perf_counter() - t0, 1e-9)
    print(
        f"Generated {args.samples} 49-turn Flop-End PBSs -> {path} "
        f"in {dt:.1f}s ({args.samples / dt:.2f} pbs/s)"
    )


def _cmd_train_flop_cfv(args: argparse.Namespace) -> None:
    res = train_flop_cfv_model(
        args.dataset,
        args.out_dir,
        epochs=args.epochs,
        batch_size=args.batch_size,
        lr=args.lr,
        compact_hidden=args.compact_hidden,
        emb_dim=args.emb_dim,
        seed=args.seed,
        device=args.device,
    )
    print(f"Trained Flop CFV net | val_mae={res.val_mae_pot * 100:.2f}% pot ({res.bin_path})")


def _cmd_flop_verify(args: argparse.Namespace) -> None:
    rng = np.random.default_rng(args.seed)
    boards = np.stack(
        [np.sort(rng.choice(52, 3, replace=False)) for _ in range(args.batch)], axis=0
    )
    dev = args.device
    spr = torch.from_numpy(
        np.exp(rng.uniform(np.log(0.25), np.log(20.0), size=args.batch)).astype(np.float32)
    ).to(dev)
    r0 = torch.from_numpy(rng.dirichlet(np.ones(FLOP_COMBOS), size=args.batch).astype(np.float32))
    r1 = torch.from_numpy(rng.dirichlet(np.ones(FLOP_COMBOS), size=args.batch).astype(np.float32))
    leaf_net = load_flop_cfv_bin(args.flop_net)
    t0 = time.perf_counter()
    res = solve_flop_pbs(boards, spr, r0, r1, leaf_net, iters=args.iters, device=dev)
    dt = max(time.perf_counter() - t0, 1e-9)
    expl = flop_exploitability(res, spr, r0, r1, leaf_net)
    zs = ((r0.to(dev) * res.cfv_p0).sum(dim=1) + (r1.to(dev) * res.cfv_p1).sum(dim=1)).abs().max()
    print(
        f"[Flop PBS] batch={args.batch} iters={args.iters} device={dev} "
        f"time={dt:.2f}s ({args.batch / dt:.1f} solves/s) | "
        f"expl mean={float(expl.mean()) * 100:.4f}% max={float(expl.max()) * 100:.4f}% pot | "
        f"zs_err={float(zs):.2e}"
    )


def _cmd_generate_preflop_pbs(args: argparse.Namespace) -> None:
    t0 = time.perf_counter()
    path = generate_preflop_pbs_dataset(
        args.out,
        args.flop_net,
        num_samples=args.samples,
        num_flops=args.num_flops,
        iters=args.iters,
        min_spr=args.min_spr,
        max_spr=args.max_spr,
        all_in_frac=args.all_in_frac,
        seed=args.seed,
        device=args.device,
    )
    dt = max(time.perf_counter() - t0, 1e-9)
    print(
        f"Generated {args.samples} Preflop-End PBSs ({args.num_flops} flops each) -> {path} "
        f"in {dt:.1f}s ({args.samples / dt:.2f} pbs/s)"
    )


def _cmd_train_preflop_cfv(args: argparse.Namespace) -> None:
    res = train_preflop_cfv_model(
        args.dataset,
        args.out_dir,
        epochs=args.epochs,
        batch_size=args.batch_size,
        lr=args.lr,
        hidden_dim=args.hidden,
        seed=args.seed,
        device=args.device,
    )
    print(
        f"Trained Preflop CFV net | val_mae={res.val_mae_pot * 100:.2f}% pot | "
        f"val_root_mae={res.val_root_mae_pot * 100:.2f}% pot ({res.bin_path})"
    )


def _cmd_preflop_verify(args: argparse.Namespace) -> None:
    dev = args.device
    leaf_net = load_preflop_cfv_bin(args.preflop_net)
    st = torch.tensor([args.stack_bb], dtype=torch.float32, device=dev)
    t0 = time.perf_counter()
    res = solve_preflop_pbs(st, leaf_net, iters=args.iters, device=dev)
    dt = max(time.perf_counter() - t0, 1e-9)
    expl = float(preflop_exploitability(res, st, leaf_net)[0]) * 100.0
    freq = (res.root_strategy[0] * res.m1_root[0][None, :]).sum(dim=1)
    summary = " ".join(
        f"{lbl}={float(p) * 100:.1f}%" for lbl, p in zip(res.action_labels[0], freq, strict=True)
    )
    print(
        f"[Preflop PBS] stack={args.stack_bb:g}BB iters={args.iters} device={dev} "
        f"time={dt * 1000:.1f}ms | expl={expl:.3f} BB/100 | "
        f"SB_EV={float(res.ev_p1_bb[0]) * 100:+.2f} BB/100 | SB root: {summary}"
    )


def _cmd_rebel_collect(args: argparse.Namespace) -> None:
    dev = args.device
    batch = collect_on_policy_pbs(
        load_turn_cfv_bin(args.turn_net).to(dev).eval(),
        load_flop_cfv_bin(args.flop_net).to(dev).eval(),
        load_preflop_cfv_bin(args.preflop_net).to(dev).eval(),
        num_episodes=args.episodes,
        explore_eps=args.explore_eps,
        iters=args.iters,
        seed=args.seed,
        device=dev,
    )
    print(
        f"[ReBeL rollout] episodes={args.episodes} | "
        f"preflop={len(batch.preflop_pbs)} flop={len(batch.flop_pbs)} turn={len(batch.turn_pbs)}"
    )


def _cmd_rebel_train(args: argparse.Namespace) -> None:
    cfg = ReBeLConfig(
        args.rounds,
        args.episodes,
        args.explore_eps,
        args.pf_flops,
        args.iters,
        args.epochs,
        args.compact_hidden,
        args.preflop_hidden,
        args.seed,
        args.emb_dim,
    )
    nets = (args.turn_net, args.flop_net, args.preflop_net)
    base = (args.base_turn_ds, args.base_flop_ds, args.base_preflop_ds)
    for m in run_rebel_self_play(args.out_dir, nets, cfg, base_ds=base, device=args.device):
        print(
            f"[ReBeL round {m.round_idx}] turn_mae={m.turn_val_mae_pot * 100:.2f}% "
            f"flop_mae={m.flop_val_mae_pot * 100:.2f}% pf_mae={m.preflop_val_mae_pot * 100:.2f}% "
            f"(root={m.preflop_root_mae_pot * 100:.2f}%) | "
            f"200BB SB_EV={m.sb_200bb_ev_bb100:+.2f} expl={m.sb_200bb_expl_bb100:.2f} BB/100"
        )


def _cmd_continuous_sizing_verify(args: argparse.Namespace) -> None:
    dev = args.device
    is_flop = args.street == "flop"
    net = (load_flop_cfv_bin if is_flop else load_turn_cfv_bin)(args.net).to(dev).eval()
    rng = np.random.default_rng(args.seed)
    n_cards, n_combos = (3, FLOP_COMBOS) if is_flop else (4, TURN_COMBOS)
    sizes, gains = [], []
    for _ in range(args.samples):
        brd = np.sort(rng.choice(52, n_cards, replace=False)).astype(np.int32)
        spr = float(np.exp(rng.uniform(np.log(1.0), np.log(12.0))))
        r0 = torch.from_numpy(rng.dirichlet(np.ones(n_combos)).astype(np.float32))
        r1 = torch.from_numpy(rng.dirichlet(np.ones(n_combos)).astype(np.float32))
        sol = solve_with_continuous_sizing(
            brd, spr, r0, r1, net, iters=args.iters, opt_steps=args.opt_steps, device=dev
        )
        sizes.append(sol.optimal_bet_frac)
        gains.append(sol.ev_gain_pot)
    print(
        f"[Continuous Sizing {args.street}] samples={args.samples} device={dev} | "
        f"b* range=[{min(sizes):.2f}x, {max(sizes):.2f}x] mean={float(np.mean(sizes)):.2f}x | "
        f"p0 EV gain mean={float(np.mean(gains)) * 100:+.3f}% max={max(gains) * 100:+.3f}% pot"
    )


def register_pbs_subcommands(
    add_parser: Callable[..., argparse.ArgumentParser], default_dev: str
) -> None:
    p_rv = add_parser("river-verify", help="Verify batched HU river PBS tree and solver")
    p_rv.add_argument("--batch", type=positive_int, default=32)
    p_rv.add_argument("--iters", type=positive_int, default=128)
    p_rv.add_argument("--seed", type=non_negative_int, default=42)
    p_rv.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_rv.set_defaults(func=_cmd_river_verify)

    p_gt = add_parser(
        "generate-turn-pbs", help="Generate exact 48-river Turn-End PBS training dataset"
    )
    p_gt.add_argument("--out", type=Path, required=True)
    p_gt.add_argument("--samples", type=positive_int, default=1000)
    p_gt.add_argument("--iters", type=positive_int, default=96)
    p_gt.add_argument("--min-spr", type=positive_float, default=0.15)
    p_gt.add_argument("--max-spr", type=positive_float, default=25.0)
    p_gt.add_argument("--all-in-frac", type=float, default=0.1)
    p_gt.add_argument("--spots-per-board", type=positive_int, default=1)
    p_gt.add_argument("--fp16", action="store_true")
    p_gt.add_argument("--compile", action="store_true")
    p_gt.add_argument("--seed", type=non_negative_int, default=42)
    p_gt.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_gt.set_defaults(func=_cmd_generate_turn_pbs)

    p_tc = add_parser("train-turn-cfv", help="Train Turn-End CFV net (.bin)")
    p_tc.add_argument("--dataset", type=Path, required=True)
    p_tc.add_argument("--out-dir", type=Path, required=True)
    p_tc.add_argument("--epochs", type=positive_int, default=40)
    p_tc.add_argument("--batch-size", type=positive_int, default=128)
    p_tc.add_argument("--lr", type=positive_float, default=2e-3)
    p_tc.add_argument("--compact-hidden", type=positive_int, default=96)
    p_tc.add_argument("--emb-dim", type=non_negative_int, default=0)
    p_tc.add_argument("--seed", type=non_negative_int, default=42)
    p_tc.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_tc.set_defaults(func=_cmd_train_turn_cfv)

    p_tv = add_parser("turn-verify", help="Verify batched HU turn PBS solver and exploitability")
    p_tv.add_argument("--turn-net", type=Path, required=True)
    p_tv.add_argument("--batch", type=positive_int, default=49)
    p_tv.add_argument("--iters", type=positive_int, default=64)
    p_tv.add_argument("--seed", type=non_negative_int, default=42)
    p_tv.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_tv.set_defaults(func=_cmd_turn_verify)

    p_tr = add_parser(
        "turn-river-verify", help="Solve HU turns jointly with all rivers; report exploitability"
    )
    p_tr.add_argument("--batch", type=positive_int, default=4)
    p_tr.add_argument("--iters", type=positive_int, default=250)
    p_tr.add_argument("--seed", type=non_negative_int, default=42)
    p_tr.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_tr.set_defaults(func=_cmd_turn_river_verify)

    p_gf = add_parser("generate-flop-pbs", help="Generate 49-turn Flop-End PBS training dataset")
    p_gf.add_argument("--out", type=Path, required=True)
    p_gf.add_argument("--turn-net", type=Path, required=True)
    p_gf.add_argument("--samples", type=positive_int, default=1000)
    p_gf.add_argument("--iters", type=positive_int, default=64)
    p_gf.add_argument("--min-spr", type=positive_float, default=0.15)
    p_gf.add_argument("--max-spr", type=positive_float, default=25.0)
    p_gf.add_argument("--all-in-frac", type=float, default=0.1)
    p_gf.add_argument("--spots-per-board", type=positive_int, default=1)
    p_gf.add_argument("--fp16", action="store_true")
    p_gf.add_argument("--compile", action="store_true")
    p_gf.add_argument("--seed", type=non_negative_int, default=42)
    p_gf.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_gf.set_defaults(func=_cmd_generate_flop_pbs)

    p_fc = add_parser("train-flop-cfv", help="Train Flop-End CFV net (.bin)")
    p_fc.add_argument("--dataset", type=Path, required=True)
    p_fc.add_argument("--out-dir", type=Path, required=True)
    p_fc.add_argument("--epochs", type=positive_int, default=50)
    p_fc.add_argument("--batch-size", type=positive_int, default=128)
    p_fc.add_argument("--lr", type=positive_float, default=2e-3)
    p_fc.add_argument("--compact-hidden", type=positive_int, default=96)
    p_fc.add_argument("--emb-dim", type=non_negative_int, default=0)
    p_fc.add_argument("--seed", type=non_negative_int, default=42)
    p_fc.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_fc.set_defaults(func=_cmd_train_flop_cfv)

    p_fv = add_parser("flop-verify", help="Verify batched HU flop PBS solver and exploitability")
    p_fv.add_argument("--flop-net", type=Path, required=True)
    p_fv.add_argument("--batch", type=positive_int, default=64)
    p_fv.add_argument("--iters", type=positive_int, default=64)
    p_fv.add_argument("--seed", type=non_negative_int, default=42)
    p_fv.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_fv.set_defaults(func=_cmd_flop_verify)

    p_gp = add_parser("generate-preflop-pbs", help="Generate 169-class Preflop-End PBS dataset")
    p_gp.add_argument("--out", type=Path, required=True)
    p_gp.add_argument("--flop-net", type=Path, required=True)
    p_gp.add_argument("--samples", type=positive_int, default=1500)
    p_gp.add_argument("--num-flops", type=positive_int, default=64)
    p_gp.add_argument("--iters", type=positive_int, default=64)
    p_gp.add_argument("--min-spr", type=positive_float, default=0.15)
    p_gp.add_argument("--max-spr", type=positive_float, default=100.0)
    p_gp.add_argument("--all-in-frac", type=float, default=0.1)
    p_gp.add_argument("--seed", type=non_negative_int, default=42)
    p_gp.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_gp.set_defaults(func=_cmd_generate_preflop_pbs)

    p_pc = add_parser("train-preflop-cfv", help="Train 169-class Preflop-End CFV net (.bin)")
    p_pc.add_argument("--dataset", type=Path, required=True)
    p_pc.add_argument("--out-dir", type=Path, required=True)
    p_pc.add_argument("--epochs", type=positive_int, default=80)
    p_pc.add_argument("--batch-size", type=positive_int, default=128)
    p_pc.add_argument("--lr", type=positive_float, default=2e-3)
    p_pc.add_argument("--hidden", type=positive_int, default=128)
    p_pc.add_argument("--seed", type=non_negative_int, default=42)
    p_pc.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_pc.set_defaults(func=_cmd_train_preflop_cfv)

    p_pv = add_parser("preflop-verify", help="Verify HU Preflop PBS solver and exploitability")
    p_pv.add_argument("--preflop-net", type=Path, required=True)
    p_pv.add_argument("--stack-bb", type=positive_float, default=200.0)
    p_pv.add_argument("--iters", type=positive_int, default=256)
    p_pv.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_pv.set_defaults(func=_cmd_preflop_verify)

    p_rc = add_parser("rebel-collect", help="Run on-policy GPU ReBeL PBS rollout diagnostics")
    p_rc.add_argument("--turn-net", type=Path, required=True)
    p_rc.add_argument("--flop-net", type=Path, required=True)
    p_rc.add_argument("--preflop-net", type=Path, required=True)
    p_rc.add_argument("--episodes", type=positive_int, default=64)
    p_rc.add_argument("--explore-eps", type=float, default=0.25)
    p_rc.add_argument("--iters", type=positive_int, default=48)
    p_rc.add_argument("--seed", type=non_negative_int, default=42)
    p_rc.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_rc.set_defaults(func=_cmd_rebel_collect)

    p_rb = add_parser("rebel-train", help="Run on-policy GPU ReBeL self-play training rounds")
    p_rb.add_argument("--out-dir", type=Path, required=True)
    p_rb.add_argument("--turn-net", type=Path, required=True)
    p_rb.add_argument("--flop-net", type=Path, required=True)
    p_rb.add_argument("--preflop-net", type=Path, required=True)
    p_rb.add_argument("--base-turn-ds", type=Path, default=None)
    p_rb.add_argument("--base-flop-ds", type=Path, default=None)
    p_rb.add_argument("--base-preflop-ds", type=Path, default=None)
    p_rb.add_argument("--rounds", type=positive_int, default=2)
    p_rb.add_argument("--episodes", type=positive_int, default=256)
    p_rb.add_argument("--explore-eps", type=float, default=0.25)
    p_rb.add_argument("--pf-flops", type=positive_int, default=64)
    p_rb.add_argument("--iters", type=positive_int, default=64)
    p_rb.add_argument("--epochs", type=positive_int, default=60)
    p_rb.add_argument("--compact-hidden", type=positive_int, default=96)
    p_rb.add_argument("--emb-dim", type=non_negative_int, default=0)
    p_rb.add_argument("--preflop-hidden", type=positive_int, default=128)
    p_rb.add_argument("--seed", type=non_negative_int, default=42)
    p_rb.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_rb.set_defaults(func=_cmd_rebel_train)

    p_cs = add_parser(
        "continuous-sizing-verify", help="Verify autograd continuous bet-size optimization"
    )
    p_cs.add_argument("--net", type=Path, required=True)
    p_cs.add_argument("--street", choices=("flop", "turn"), default="turn")
    p_cs.add_argument("--samples", type=positive_int, default=8)
    p_cs.add_argument("--iters", type=positive_int, default=64)
    p_cs.add_argument("--opt-steps", type=positive_int, default=20)
    p_cs.add_argument("--seed", type=non_negative_int, default=42)
    p_cs.add_argument("--device", type=parse_torch_device, default=default_dev)
    p_cs.set_defaults(func=_cmd_continuous_sizing_verify)

    register_study_subcommands(add_parser, default_dev)
