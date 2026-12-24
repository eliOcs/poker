"""On-policy GPU ReBeL self-play loop updating Turn, Flop, and Preflop CFV networks."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from .flop_cfv_net import load_flop_cfv_bin, train_flop_cfv_models
from .flop_oracle import solve_flop_end_pbs
from .preflop_cfv_net import load_preflop_cfv_bin, train_preflop_cfv_model
from .preflop_oracle import solve_preflop_end_pbs
from .preflop_solver import preflop_exploitability, solve_preflop_pbs
from .rebel_rollout import PostflopPBS, collect_on_policy_pbs
from .turn_cfv_net import CompactTurnCFVNet, load_turn_cfv_bin, train_turn_cfv_models
from .turn_oracle import save_pbs_dataset_npz, solve_turn_end_pbs


@dataclass(frozen=True, slots=True)
class ReBeLConfig:
    """Hyperparameters for on-policy GPU ReBeL self-play training."""

    rounds: int = 2
    episodes_per_round: int = 256
    explore_eps: float = 0.25
    pf_num_flops: int = 64
    oracle_iters: int = 64
    train_epochs: int = 60
    compact_hidden: int = 96
    preflop_hidden: int = 128
    seed: int = 42
    emb_dim: int = 0


@dataclass(frozen=True, slots=True)
class ReBeLRoundMetrics:
    """Validation accuracy and 200 BB preflop equilibrium metrics for one ReBeL round."""

    round_idx: int
    turn_val_mae_pot: float
    flop_val_mae_pot: float
    preflop_val_mae_pot: float
    preflop_root_mae_pot: float
    sb_200bb_ev_bb100: float
    sb_200bb_expl_bb100: float


def merge_npz_datasets(base_path: Path | None, extra_path: Path, out_path: Path) -> Path:
    """Concatenate a new `.npz` PBS dataset onto an optional base `.npz` dataset."""
    if base_path is None:
        if extra_path != out_path:
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(extra_path.read_bytes())
        return out_path
    base, extra = np.load(base_path), np.load(extra_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    merged = {k: np.concatenate([base[k], extra[k]]) for k in extra.files}
    np.savez_compressed(out_path, allow_pickle=False, **merged)
    return out_path


def _solve_preflop_batch(
    batch: list[tuple[float, np.ndarray, np.ndarray]],
    flop_net: CompactTurnCFVNet,
    out_path: Path,
    cfg: ReBeLConfig,
    seed: int,
    dev: torch.device,
) -> Path:
    rng = np.random.default_rng(seed)
    sols = [
        solve_preflop_end_pbs(
            spr,
            torch.from_numpy(r0),
            torch.from_numpy(r1),
            flop_net,
            num_flops=cfg.pf_num_flops,
            iters=cfg.oracle_iters,
            seed=int(rng.integers(0, 2**31 - 1)),
            device=dev,
        )
        for spr, r0, r1 in batch
    ]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    cols = {
        k: np.stack([getattr(s, k).cpu().numpy() for s in sols])
        for k in ("m0", "m1", "w0", "w1", "v0", "v1")
    }
    np.savez_compressed(
        out_path, allow_pickle=False, spr=np.array([x[0] for x in batch], dtype=np.float32), **cols
    )
    return out_path


def _retrain_postflop(
    street: str,
    pbs_list: list[PostflopPBS],
    base_ds: Path | None,
    cur_net: Path,
    rdir: Path,
    cfg: ReBeLConfig,
    seed: int,
    dev: torch.device,
    turn_net: CompactTurnCFVNet | None = None,
) -> tuple[Path | None, Path, float, CompactTurnCFVNet]:
    loader = load_turn_cfv_bin if turn_net is None else load_flop_cfv_bin
    if not pbs_list:
        return base_ds, cur_net, 0.0, loader(cur_net).to(dev).eval()
    recs = []
    for b, s, r0, r1 in pbs_list:
        t0, t1 = torch.from_numpy(r0), torch.from_numpy(r1)
        sol = (
            solve_turn_end_pbs(b, s, t0, t1, iters=cfg.oracle_iters, device=dev)
            if turn_net is None
            else solve_flop_end_pbs(b, s, t0, t1, turn_net, iters=cfg.oracle_iters, device=dev)
        )
        recs.append((b, s, r0, r1, sol))
    ds = merge_npz_datasets(
        base_ds,
        save_pbs_dataset_npz(rdir / f"{street}_onpolicy.npz", recs),
        rdir / f"{street}_merged.npz",
    )
    if int(np.load(ds)["spr"].shape[0]) < 4:
        return ds, cur_net, 0.0, loader(cur_net).to(dev).eval()
    h = cfg.compact_hidden
    res = (train_turn_cfv_models if turn_net is None else train_flop_cfv_models)(
        ds,
        rdir / f"{street}_net",
        epochs=cfg.train_epochs,
        compact_hidden=h,
        emb_dim=cfg.emb_dim,
        full_hidden=h,
        seed=seed,
        device=dev,
    )
    return (
        ds,
        res.compact_bin_path,
        res.compact_val_mae_pot,
        loader(res.compact_bin_path).to(dev).eval(),
    )


def run_rebel_self_play(
    out_dir: Path,
    init_nets: tuple[Path, Path, Path],
    config: ReBeLConfig,
    *,
    base_ds: tuple[Path | None, Path | None, Path | None] = (None, None, None),
    device: torch.device | None = None,
) -> list[ReBeLRoundMetrics]:
    """Run bottom-up GPU ReBeL self-play rounds updating Turn, Flop, and Preflop CFV nets."""
    if config.rounds < 1 or config.episodes_per_round < 4:
        raise ValueError(f"Need rounds >= 1 and episodes_per_round >= 4, got {config.rounds}")
    dev = device if device is not None else torch.device("cpu")
    cur_t, cur_f, cur_p = init_nets
    ds_t, ds_f, ds_p = base_ds
    history: list[ReBeLRoundMetrics] = []
    for r_idx in range(1, config.rounds + 1):
        rdir, sd = out_dir / f"round_{r_idx}", config.seed + r_idx
        t0, f0, p0 = (
            load_turn_cfv_bin(cur_t).to(dev).eval(),
            load_flop_cfv_bin(cur_f).to(dev).eval(),
            load_preflop_cfv_bin(cur_p).to(dev).eval(),
        )
        batch = collect_on_policy_pbs(
            t0,
            f0,
            p0,
            num_episodes=config.episodes_per_round,
            explore_eps=config.explore_eps,
            iters=config.oracle_iters,
            seed=config.seed + r_idx * 1009,
            device=dev,
        )
        ds_t, cur_t, t_mae, t_net = _retrain_postflop(
            "turn", batch.turn_pbs, ds_t, cur_t, rdir, config, sd, dev
        )
        ds_f, cur_f, f_mae, f_net = _retrain_postflop(
            "flop", batch.flop_pbs, ds_f, cur_f, rdir, config, sd, dev, t_net
        )
        p_new = _solve_preflop_batch(
            batch.preflop_pbs, f_net, rdir / "preflop_onpolicy.npz", config, sd * 37, dev
        )
        ds_p = merge_npz_datasets(ds_p, p_new, rdir / "preflop_merged.npz")
        p_res = train_preflop_cfv_model(
            ds_p,
            rdir / "preflop_net",
            epochs=config.train_epochs,
            hidden_dim=config.preflop_hidden,
            seed=sd,
            device=dev,
        )
        cur_p, p_net = p_res.bin_path, load_preflop_cfv_bin(p_res.bin_path).to(dev).eval()
        st200 = torch.tensor([200.0], dtype=torch.float32, device=dev)
        pf200 = solve_preflop_pbs(st200, p_net, iters=max(config.oracle_iters, 64), device=dev)
        expl = float(preflop_exploitability(pf200, st200, p_net)[0]) * 100.0
        ev = float(pf200.ev_p1_bb[0]) * 100.0
        history.append(
            ReBeLRoundMetrics(
                r_idx, t_mae, f_mae, p_res.val_mae_pot, p_res.val_root_mae_pot, ev, expl
            )
        )
    return history
