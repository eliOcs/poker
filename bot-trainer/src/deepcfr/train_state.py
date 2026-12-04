"""Atomic persistence and validation for lossless Deep CFR training state."""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Protocol, TypedDict

import numpy as np
import torch

from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.reservoir import ReservoirBuffer, StratifiedReservoirBuffer


@dataclass(frozen=True, slots=True)
class StandardCheckpoints:
    out_dir: str
    save_every: int = 10
    save_state_every: int = 0

    def __post_init__(self) -> None:
        if not self.out_dir.strip():
            raise ValueError("out_dir must be a non-empty path")
        if self.save_every <= 0:
            raise ValueError(f"save_every must be positive, got {self.save_every}")
        if self.save_state_every < 0:
            raise ValueError(f"save_state_every must be non-negative, got {self.save_state_every}")


@dataclass(frozen=True, slots=True)
class DistilledCheckpoints:
    out_dir: str
    save_every: int = 10
    snapshot_every: int = 20
    max_snapshots: int = 24
    save_state_every: int = 0

    def __post_init__(self) -> None:
        if not self.out_dir.strip():
            raise ValueError("out_dir must be a non-empty path")
        if self.save_every <= 0:
            raise ValueError(f"save_every must be positive, got {self.save_every}")
        if self.snapshot_every <= 0:
            raise ValueError(f"snapshot_every must be positive, got {self.snapshot_every}")
        if self.max_snapshots < 2:
            raise ValueError(f"max_snapshots must be >= 2, got {self.max_snapshots}")
        if self.save_state_every < 0:
            raise ValueError(f"save_state_every must be non-negative, got {self.save_state_every}")


@dataclass(frozen=True, slots=True)
class UniformReservoir:
    checkpoints: StandardCheckpoints | None = None


ReservoirStratProfile = Literal["v6", "v7", "v8"]


@dataclass(frozen=True, slots=True)
class StratifiedReservoir:
    checkpoints: StandardCheckpoints | DistilledCheckpoints | None = None
    profile: ReservoirStratProfile = "v6"


StoragePlan = UniformReservoir | StratifiedReservoir


class TrainStateConfig(Protocol):
    @property
    def hidden_dim(self) -> int: ...
    @property
    def card_embed_dim(self) -> int: ...
    @property
    def num_blocks(self) -> int: ...
    @property
    def storage(self) -> StoragePlan: ...
    @property
    def weighted_reservoir(self) -> bool: ...
    @property
    def iterations(self) -> int: ...


TRAIN_STATE_FILENAME, _TRAIN_STATE_VERSION = "train_state.pt", 1
_Buffer = ReservoirBuffer | StratifiedReservoirBuffer


BaseIterLogDict = TypedDict(
    "BaseIterLogDict",
    {
        "iter": int,
        "trav_sec": float,
        "train_sec": float,
        "nodes": int,
        "nodes_per_sec": float,
        "adv_buf": int,
        "strat_buf": int,
        "adv_loss": float,
    },
)
StratIterLogDict = TypedDict(
    "StratIterLogDict",
    {
        "iter": int,
        "trav_sec": float,
        "train_sec": float,
        "nodes": int,
        "nodes_per_sec": float,
        "adv_buf": int,
        "strat_buf": int,
        "adv_loss": float,
        "strat_loss": float,
    },
)
DistilledIterLogDict = TypedDict(
    "DistilledIterLogDict",
    {
        "iter": int,
        "trav_sec": float,
        "train_sec": float,
        "nodes": int,
        "nodes_per_sec": float,
        "adv_buf": int,
        "strat_buf": int,
        "adv_loss": float,
        "strat_loss": float,
        "sdcfr_loss": float,
    },
)
IterLogDict = BaseIterLogDict | StratIterLogDict | DistilledIterLogDict
CompletedTrainSummaryDict = TypedDict(
    "CompletedTrainSummaryDict",
    {
        "completed_iteration": int,
        "target_iterations": int,
        "stopped_early": Literal[False],
        "total_sec": float,
        "strat_train_sec": float,
        "final_strat_loss": float,
        "total_traversals": int,
        "total_nodes": int,
        "adv_buf_size": int,
        "strat_buf_size": int,
        "iter_logs": list[IterLogDict],
    },
)
StoppedTrainSummaryDict = TypedDict(
    "StoppedTrainSummaryDict",
    {
        "completed_iteration": int,
        "target_iterations": int,
        "stopped_early": Literal[True],
        "total_sec": float,
        "strat_train_sec": float,
        "final_strat_loss": float | None,
        "total_traversals": int,
        "total_nodes": int,
        "adv_buf_size": int,
        "strat_buf_size": int,
        "iter_logs": list[IterLogDict],
    },
)
TrainSummaryDict = CompletedTrainSummaryDict | StoppedTrainSummaryDict


@dataclass(frozen=True, slots=True)
class SavedStrategyRecord:
    iteration: int
    loss: float
    state_dict: dict[str, torch.Tensor]


@dataclass(frozen=True, slots=True)
class RestoredTrainingState:
    iteration: int
    total_nodes: int
    total_traversals: int
    prior_elapsed_sec: float
    iter_logs: list[IterLogDict]
    adv_snapshots: list[tuple[float, dict[str, torch.Tensor]]]
    last_strat: SavedStrategyRecord | None = None


def atomic_torch_save(payload: dict[str, Any], path: str | Path) -> None:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.tmp.{os.getpid()}")
    try:
        torch.save(payload, tmp)
        os.replace(tmp, target)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _expected_arch(cfg: TrainStateConfig) -> dict[str, int]:
    return {
        "feature_dim": NLHE_FEATURE_DIM,
        "num_actions": NUM_ACTIONS,
        "hidden_dim": cfg.hidden_dim,
        "card_embed_dim": cfg.card_embed_dim,
        "num_blocks": cfg.num_blocks,
    }


def _storage_sig(
    cfg: TrainStateConfig,
) -> tuple[Literal["uniform"], None] | tuple[Literal["stratified"], ReservoirStratProfile]:
    if isinstance(cfg.storage, StratifiedReservoir):
        return ("stratified", cfg.storage.profile)
    if isinstance(cfg.storage, UniformReservoir):
        return ("uniform", None)
    raise TypeError(f"Unsupported storage plan: {cfg.storage!r}")


def _req_non_neg_int(d: dict[str, Any], key: str) -> int:
    val = d.get(key)
    if isinstance(val, bool) or not isinstance(val, int) or val < 0:
        raise ValueError(f"training state.{key} must be a non-negative int, got {val!r}")
    return val


def _req_finite(val: Any, name: str, *, min_val: float | None = None) -> float:
    if (
        isinstance(val, bool)
        or not isinstance(val, (int, float))
        or not math.isfinite(val)
        or (min_val is not None and val < min_val)
    ):
        raise ValueError(f"invalid {name}: {val!r}")
    return float(val)


def _check_sd(ref: dict[str, torch.Tensor], sd: Any, name: str) -> dict[str, torch.Tensor]:
    if not isinstance(sd, dict) or set(sd.keys()) != set(ref.keys()):
        raise ValueError(f"training state {name} keys do not match network architecture")
    checked: dict[str, torch.Tensor] = {}
    for k, ref_t in ref.items():
        t = sd[k]
        if not isinstance(t, torch.Tensor) or tuple(t.shape) != tuple(ref_t.shape):
            raise ValueError(f"training state {name}.{k!r} has invalid shape")
        cast_t = t.to(dtype=ref_t.dtype)
        if not torch.isfinite(cast_t).all():
            raise ValueError(f"training state {name}.{k!r} is non-finite in {ref_t.dtype}")
        checked[k] = cast_t
    return checked


def _parse_snapshots(
    raw: Any, ref_sd: dict[str, torch.Tensor]
) -> list[tuple[float, dict[str, torch.Tensor]]]:
    if not isinstance(raw, list):
        raise ValueError("training state adv_snapshots must be a list")
    out: list[tuple[float, dict[str, torch.Tensor]]] = []
    for idx, item in enumerate(raw):
        if not (isinstance(item, (list, tuple)) and len(item) == 2):
            raise ValueError(f"invalid adv_snapshots[{idx}] entry")
        w = _req_finite(item[0], f"adv_snapshots[{idx}].weight")
        if w <= 0.0:
            raise ValueError(f"adv_snapshots[{idx}].weight must be positive, got {w!r}")
        out.append((w, _check_sd(ref_sd, item[1], f"adv_snapshots[{idx}]")))
    return out


def save_training_state(
    path: str | Path,
    cfg: TrainStateConfig,
    adv_net: NLHEDeepCFRNet,
    adv_buffer: _Buffer,
    strat_buffer: _Buffer,
    restored: RestoredTrainingState,
    rng: np.random.Generator,
    device: torch.device,
) -> None:
    storage_kind, storage_profile = _storage_sig(cfg)
    ls = restored.last_strat
    atomic_torch_save(
        {
            "version": _TRAIN_STATE_VERSION,
            "iteration": restored.iteration,
            "arch": _expected_arch(cfg),
            "storage_kind": storage_kind,
            "storage_profile": storage_profile,
            "weighted_reservoir": cfg.weighted_reservoir,
            "total_nodes": restored.total_nodes,
            "total_traversals": restored.total_traversals,
            "prior_elapsed_sec": restored.prior_elapsed_sec,
            "iter_logs": restored.iter_logs,
            "last_strat_iter": ls.iteration if ls else None,
            "last_strat_loss": ls.loss if ls else None,
            "advantage_state_dict": {
                k: v.detach().cpu().clone() for k, v in adv_net.state_dict().items()
            },
            "strategy_state_dict": {k: v.detach().cpu().clone() for k, v in ls.state_dict.items()}
            if ls
            else None,
            "adv_buffer": adv_buffer.state_dict(),
            "strat_buffer": strat_buffer.state_dict(),
            "adv_snapshots": restored.adv_snapshots,
            "rng_numpy": rng.bit_generator.state,
            "rng_torch_cpu": torch.get_rng_state(),
            "rng_torch_cuda": torch.cuda.get_rng_state(device) if device.type == "cuda" else None,
        },
        path,
    )


def _parse_iter_logs(raw: object, expected_iterations: int) -> list[IterLogDict]:
    if not isinstance(raw, list) or len(raw) != expected_iterations:
        raise ValueError(f"training state iter_logs must cover iterations 1..{expected_iterations}")
    parsed: list[IterLogDict] = []
    for idx, row in enumerate(raw, 1):
        if not isinstance(row, dict) or type(row.get("iter")) is not int or row["iter"] != idx:
            raise ValueError(
                f"training state iter_logs must cover iterations 1..{expected_iterations}"
            )
        trav_sec = _req_finite(row.get("trav_sec"), f"iter_logs[{idx}].trav_sec", min_val=0.0)
        train_sec = _req_finite(row.get("train_sec"), f"iter_logs[{idx}].train_sec", min_val=0.0)
        nodes = _req_non_neg_int(row, "nodes")
        nodes_per_sec = _req_finite(
            row.get("nodes_per_sec"), f"iter_logs[{idx}].nodes_per_sec", min_val=0.0
        )
        adv_buf = _req_non_neg_int(row, "adv_buf")
        strat_buf = _req_non_neg_int(row, "strat_buf")
        adv_loss = _req_finite(row.get("adv_loss"), f"iter_logs[{idx}].adv_loss")
        has_strat = "strat_loss" in row
        has_sdcfr = "sdcfr_loss" in row
        if has_sdcfr and not has_strat:
            raise ValueError(f"iter_logs[{idx}] has sdcfr_loss without strat_loss")
        if has_strat and has_sdcfr:
            entry: IterLogDict = {
                "iter": idx,
                "trav_sec": trav_sec,
                "train_sec": train_sec,
                "nodes": nodes,
                "nodes_per_sec": nodes_per_sec,
                "adv_buf": adv_buf,
                "strat_buf": strat_buf,
                "adv_loss": adv_loss,
                "strat_loss": _req_finite(row["strat_loss"], f"iter_logs[{idx}].strat_loss"),
                "sdcfr_loss": _req_finite(row["sdcfr_loss"], f"iter_logs[{idx}].sdcfr_loss"),
            }
        elif has_strat:
            entry = {
                "iter": idx,
                "trav_sec": trav_sec,
                "train_sec": train_sec,
                "nodes": nodes,
                "nodes_per_sec": nodes_per_sec,
                "adv_buf": adv_buf,
                "strat_buf": strat_buf,
                "adv_loss": adv_loss,
                "strat_loss": _req_finite(row["strat_loss"], f"iter_logs[{idx}].strat_loss"),
            }
        else:
            entry = {
                "iter": idx,
                "trav_sec": trav_sec,
                "train_sec": train_sec,
                "nodes": nodes,
                "nodes_per_sec": nodes_per_sec,
                "adv_buf": adv_buf,
                "strat_buf": strat_buf,
                "adv_loss": adv_loss,
            }
        parsed.append(entry)
    return parsed


def load_training_state(
    path: str | Path,
    cfg: TrainStateConfig,
    adv_net: NLHEDeepCFRNet,
    adv_buffer: _Buffer,
    strat_buffer: _Buffer,
    rng: np.random.Generator,
    device: torch.device,
) -> RestoredTrainingState:
    state = torch.load(Path(path), map_location="cpu", weights_only=True)
    if (
        not isinstance(state, dict)
        or state.get("version") != _TRAIN_STATE_VERSION
        or isinstance(state.get("version"), bool)
    ):
        raise ValueError("invalid or unsupported training state file")
    iteration, total_nodes, total_traversals = (
        _req_non_neg_int(state, "iteration"),
        _req_non_neg_int(state, "total_nodes"),
        _req_non_neg_int(state, "total_traversals"),
    )
    if iteration > cfg.iterations:
        raise ValueError(
            f"Saved state iteration {iteration} exceeds configured iterations {cfg.iterations}"
        )
    prior_elapsed = _req_finite(state.get("prior_elapsed_sec"), "prior_elapsed_sec", min_val=0.0)
    if state.get("arch") != _expected_arch(cfg) or (
        state.get("storage_kind"),
        state.get("storage_profile"),
        state.get("weighted_reservoir"),
    ) != (*_storage_sig(cfg), cfg.weighted_reservoir):
        raise ValueError(
            "training state architecture or storage configuration does not match current config"
        )
    iter_logs = _parse_iter_logs(state.get("iter_logs"), iteration)
    ref_sd = adv_net.state_dict()
    adv_sd = _check_sd(ref_sd, state.get("advantage_state_dict"), "advantage_state_dict")
    s_iter, s_loss, s_sd = (
        state.get("last_strat_iter"),
        state.get("last_strat_loss"),
        state.get("strategy_state_dict"),
    )
    last_strat: SavedStrategyRecord | None = None
    if not (s_sd is None and s_iter is None and s_loss is None):
        if s_sd is None or s_iter is None or s_loss is None:
            raise ValueError(
                "training state strategy metadata and strategy_state_dict are inconsistent"
            )
        parsed_iter = _req_non_neg_int(state, "last_strat_iter")
        if parsed_iter == 0 or parsed_iter > iteration:
            raise ValueError(f"last_strat_iter {parsed_iter} out of range 1..{iteration}")
        last_strat = SavedStrategyRecord(
            parsed_iter,
            _req_finite(s_loss, "last_strat_loss"),
            _check_sd(ref_sd, s_sd, "strategy_state_dict"),
        )
    adv_snapshots = _parse_snapshots(state.get("adv_snapshots"), ref_sd)
    rng_numpy, rng_cpu, rng_cuda = (
        state.get("rng_numpy"),
        state.get("rng_torch_cpu"),
        state.get("rng_torch_cuda"),
    )
    if not isinstance(rng_numpy, dict) or not isinstance(rng_cpu, torch.Tensor):
        raise ValueError("training state is missing RNG state")
    if (device.type == "cuda") != isinstance(rng_cuda, torch.Tensor) or (
        device.type != "cuda" and rng_cuda is not None
    ):
        raise ValueError(f"training state device RNG does not match target device {device.type!r}")
    adv_buffer.load_state_dict(state.get("adv_buffer"))
    strat_buffer.load_state_dict(state.get("strat_buffer"))
    adv_net.load_state_dict(adv_sd)
    rng.bit_generator.state = rng_numpy
    torch.set_rng_state(rng_cpu.to(dtype=torch.uint8, device="cpu"))
    if device.type == "cuda" and isinstance(rng_cuda, torch.Tensor):
        torch.cuda.set_rng_state(rng_cuda.to(dtype=torch.uint8, device="cpu"), device)
    return RestoredTrainingState(
        iteration,
        total_nodes,
        total_traversals,
        prior_elapsed,
        iter_logs,
        adv_snapshots,
        last_strat,
    )
