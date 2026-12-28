"""Multi-player RNaD trajectory collection on the C++17 + OpenMP rollout engine."""

from __future__ import annotations

import ctypes
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np

from deepcfr.games.tables import TableBatch

from . import get_native_lib

_I32, _I64, _F32, _BOOL = ctypes.c_int32, ctypes.c_int64, ctypes.c_float, ctypes.c_bool
_INPUTS = ((_I64, (7,)), (_F32, (117,)), (_F32, (32, 19)), (_BOOL, (32,)), (_BOOL, (8,)))
_CALLBACK_COLUMNS = (*_INPUTS, (_I32, ()), *[(_F32, ())] * 3)
_BATCH_COLUMNS = (*_INPUTS, (_I32, ()), *[(_F32, ())] * 3, (_I32, ()))
_InferCallback = ctypes.CFUNCTYPE(_I32, _I32, *[ctypes.c_void_p] * len(_CALLBACK_COLUMNS))


_TABLE_COLUMNS = {
    "num_seats": np.int32,
    "buttons": np.int32,
    "stacks": np.int32,
    "prizes": np.float64,
    "others": np.int32,
}


class _RolloutParams(ctypes.Structure):
    _fields_ = (
        ("num_hands", _I32),
        ("eta", _F32),
        ("seed", ctypes.c_uint64),
        *((name, ctypes.c_void_p) for name in _TABLE_COLUMNS),
    )


@dataclass(frozen=True, slots=True)
class NativeRNaDBatch:
    """Decisions of every (hand, seat) trajectory, stored back to back in `traj_lengths` order."""

    card_ids: np.ndarray
    state_feats: np.ndarray
    action_tokens: np.ndarray
    action_pad_mask: np.ndarray
    legal_mask: np.ndarray
    actions: np.ndarray
    behav_log_p: np.ndarray
    reg_log_p: np.ndarray
    rewards: np.ndarray
    traj_lengths: np.ndarray


def _views(addresses: Iterable[int], columns: Sequence[Any], n: int) -> list[np.ndarray]:
    return [
        np.ctypeslib.as_array(ctypes.cast(address, ctypes.POINTER(ctype)), shape=(n, *width))
        for address, (ctype, width) in zip(addresses, columns, strict=True)
    ]


def run_native_rnad_rollout(
    infer_fn: Callable[..., Iterable[Sequence[int] | np.ndarray]],
    tables: TableBatch,
    *,
    eta: float,
    seed: int,
) -> NativeRNaDBatch:
    """Play a hand to the end at each table.

    `infer_fn` maps `card_ids`..`legal_mask` views to the chosen actions and their log-probs under
    the behavior, target, and regularization policies.
    """
    errors: list[BaseException] = []

    def on_ply(n: int, *addresses: int) -> int:
        try:
            views = _views(addresses, _CALLBACK_COLUMNS, n)
            inputs, outputs = views[: len(_INPUTS)], views[len(_INPUTS) :]
            for out, decided in zip(outputs, infer_fn(*inputs), strict=True):
                np.copyto(out, decided)
            legal, actions = inputs[-1], outputs[0]
            if actions.min() < 0 or not legal[np.arange(n), actions].all():
                raise ValueError("infer_fn chose an illegal action")
            return 0
        # Exceptions cannot unwind across the C++ ctypes callback boundary; the caller re-raises.
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)
            return 1

    columns = [
        np.ascontiguousarray(getattr(tables, name), column_type)
        for name, column_type in _TABLE_COLUMNS.items()
    ]
    params = _RolloutParams(len(tables), eta, seed, *(c.ctypes.data for c in columns))
    lib = get_native_lib()
    lib.run_rnad_rollout_c.restype = ctypes.c_void_p
    lib.free_rnad_rollout_c.argtypes = [ctypes.c_void_p]
    addresses, num_steps = (ctypes.c_void_p * len(_BATCH_COLUMNS))(), _I64()
    handle = lib.run_rnad_rollout_c(
        ctypes.byref(params), _InferCallback(on_ply), addresses, ctypes.byref(num_steps)
    )
    if errors:
        raise errors[0]
    if not handle:
        raise RuntimeError("native RNaD rollout failed")
    try:
        *steps, trajectory_ids = _views(addresses, _BATCH_COLUMNS, num_steps.value)
        by_trajectory = np.argsort(trajectory_ids, kind="stable")
        traj_lengths = np.unique(trajectory_ids, return_counts=True)[1].astype(np.int32)
        return NativeRNaDBatch(*(col[by_trajectory] for col in steps), traj_lengths=traj_lengths)
    finally:
        lib.free_rnad_rollout_c(handle)
