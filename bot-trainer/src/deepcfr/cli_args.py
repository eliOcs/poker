from __future__ import annotations

import argparse
import math

import torch

from deepcfr.games.nlhe6max_state import BIG_BLIND
from deepcfr.offtree_eval import OffTreePoolName, parse_offtree_pool_name
from deepcfr.scripted_opponents import OpponentPoolName, parse_opponent_pool_name

_MAX_INT32 = (1 << 31) - 1
_MAX_STACK_BB = float(_MAX_INT32 // (16 * BIG_BLIND))


def stack_bb_float(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value) or value <= 0.0 or value > _MAX_STACK_BB:
        raise argparse.ArgumentTypeError(
            f"must be a finite number in (0, {_MAX_STACK_BB:.0f}], got {raw}"
        )
    return value


def positive_int(raw: str) -> int:
    value = int(raw)
    if value <= 0 or value > _MAX_INT32:
        raise argparse.ArgumentTypeError(f"must be an integer in 1..{_MAX_INT32}, got {raw}")
    return value


def non_negative_int(raw: str) -> int:
    value = int(raw)
    if value < 0:
        raise argparse.ArgumentTypeError(f"must be a non-negative integer, got {raw}")
    return value


def percent_int(raw: str) -> int:
    value = int(raw)
    if not (0 <= value <= 100):
        raise argparse.ArgumentTypeError(f"must be an integer in 0..100, got {raw}")
    return value


def positive_float(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value) or value <= 0.0:
        raise argparse.ArgumentTypeError(f"must be a positive finite number, got {raw}")
    return value


def non_negative_float(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value) or value < 0.0:
        raise argparse.ArgumentTypeError(f"must be a non-negative finite number, got {raw}")
    return value


def unit_interval_float(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value) or value <= 0.0 or value > 1.0:
        raise argparse.ArgumentTypeError(f"must be a finite number in (0, 1], got {raw}")
    return value


def parse_torch_device(raw: str) -> torch.device:
    try:
        dev = torch.device(raw)
    except RuntimeError as exc:
        raise argparse.ArgumentTypeError(f"invalid device {raw!r}: {exc}") from exc
    if dev.type == "cuda" and not torch.cuda.is_available():
        raise argparse.ArgumentTypeError("CUDA device requested but CUDA is not available")
    return dev


def parse_opponents_arg(raw: str) -> list[OpponentPoolName]:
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


def parse_offtree_pools_arg(raw: str) -> list[OffTreePoolName]:
    pools: list[OffTreePoolName] = []
    for item in raw.split(","):
        name = item.strip()
        if not name:
            continue
        try:
            pools.append(parse_offtree_pool_name(name))
        except ValueError as exc:
            raise argparse.ArgumentTypeError(str(exc)) from exc
    return pools


def prob_cutoff_float(raw: str) -> float:
    value = float(raw)
    if not math.isfinite(value) or value < 0.0 or value > 1.0:
        raise argparse.ArgumentTypeError(f"must be a finite number in [0, 1], got {raw}")
    return value
