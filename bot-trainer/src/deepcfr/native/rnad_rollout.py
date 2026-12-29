"""Multi-player RNaD trajectory collection on the C++17 + OpenMP rollout engine."""

from __future__ import annotations

import ctypes
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, fields
from typing import Any

import numpy as np

from deepcfr.games.nlhe6max_state import FULL_RING_SEATS
from deepcfr.games.tables import TableBatch

from . import get_native_lib

_I32, _I64, _F32, _BOOL = ctypes.c_int32, ctypes.c_int64, ctypes.c_float, ctypes.c_bool
_INPUTS = ((_I64, (7,)), (_F32, (135,)), (_F32, (32, 19)), (_BOOL, (32,)), (_BOOL, (8,)))
_SEEN = (*_INPUTS, (_I32, ()))
_CALLBACK_COLUMNS = (*_SEEN, (_I32, ()), *[(_F32, ())] * 3)
_BATCH_COLUMNS = (*_INPUTS, (_I32, ()), *[(_F32, ())] * 3, (_I32, ()))
_InferCallback = ctypes.CFUNCTYPE(_I32, _I32, *[ctypes.c_void_p] * len(_CALLBACK_COLUMNS))


_TABLE_COLUMN_NAMES = ("num_seats", "buttons", "stacks", "prizes", "others", "seeds", "payoffs_bb")


class _RolloutParams(ctypes.Structure):
    _fields_ = (
        ("num_hands", _I32),
        ("eta", _F32),
        *((name, ctypes.c_void_p) for name in _TABLE_COLUMN_NAMES),
    )


@dataclass(frozen=True, slots=True)
class NativeRNaDBatch:
    """Decisions of every (hand, seat) trajectory, stored back to back in `traj_lengths` order.

    `deciders` holds each trajectory's hand and seat, as `FULL_RING_SEATS * hand + seat`, and
    `depths_bb` how much that seat could lose or win against one opponent.
    """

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
    deciders: np.ndarray
    depths_bb: np.ndarray


def take_trajectories(batch: NativeRNaDBatch, trajectories: np.ndarray) -> NativeRNaDBatch:
    """Pick trajectories by their positions, in the order given."""
    ends = np.cumsum(batch.traj_lengths)
    lengths = batch.traj_lengths[trajectories]
    new_ends = np.cumsum(lengths)
    steps = np.repeat(ends[trajectories] - new_ends, lengths) + np.arange(lengths.sum())
    *per_step, _lengths, _deciders, _depths = fields(batch)
    return NativeRNaDBatch(
        **{f.name: getattr(batch, f.name)[steps] for f in per_step},
        traj_lengths=lengths,
        deciders=batch.deciders[trajectories],
        depths_bb=batch.depths_bb[trajectories],
    )


def _views(addresses: Iterable[int], columns: Sequence[Any], n: int) -> list[np.ndarray]:
    return [
        np.ctypeslib.as_array(ctypes.cast(address, ctypes.POINTER(ctype)), shape=(n, *width))
        for address, (ctype, width) in zip(addresses, columns, strict=True)
    ]


def _play_hands(
    infer_fn: Callable[..., Iterable[Sequence[int] | np.ndarray]], tables: TableBatch, eta: float
) -> tuple[NativeRNaDBatch, np.ndarray]:
    errors: list[BaseException] = []

    def on_ply(n: int, *addresses: int) -> int:
        try:
            views = _views(addresses, _CALLBACK_COLUMNS, n)
            inputs, outputs = views[: len(_SEEN)], views[len(_SEEN) :]
            for out, decided in zip(outputs, infer_fn(*inputs), strict=True):
                np.copyto(out, decided)
            legal, actions = inputs[4], outputs[0]
            if actions.min() < 0 or not legal[np.arange(n), actions].all():
                raise ValueError("infer_fn chose an illegal action")
            return 0
        # Exceptions cannot unwind across the C++ ctypes callback boundary; the caller re-raises.
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)
            return 1

    int_columns = (tables.num_seats, tables.buttons, tables.stacks, tables.others)
    num_seats, buttons, stacks, others = (np.ascontiguousarray(c, np.int32) for c in int_columns)
    prizes = np.ascontiguousarray(tables.prizes, np.float64)
    seeds = np.ascontiguousarray(tables.seeds, np.uint64)
    payoffs_bb = np.zeros((len(tables), FULL_RING_SEATS), dtype=np.float32)
    columns = (num_seats, buttons, stacks, prizes, others, seeds, payoffs_bb)
    params = _RolloutParams(len(tables), eta, *(c.ctypes.data for c in columns))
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
        deciders, traj_lengths = np.unique(trajectory_ids, return_counts=True)
        batch = NativeRNaDBatch(
            *(col[by_trajectory] for col in steps),
            traj_lengths=traj_lengths.astype(np.int32),
            deciders=deciders,
            depths_bb=tables.most_to_lose_bb(*np.divmod(deciders, FULL_RING_SEATS)),
        )
        return batch, payoffs_bb
    finally:
        lib.free_rnad_rollout_c(handle)


def run_native_rnad_rollout(
    infer_fn: Callable[..., Iterable[Sequence[int] | np.ndarray]],
    tables: TableBatch,
    *,
    eta: float,
) -> NativeRNaDBatch:
    """Play a hand to the end at each table.

    `infer_fn` maps `card_ids`..`legal_mask` views and each decision's hand and seat, numbered as
    in `NativeRNaDBatch.deciders`, to the chosen actions and their log-probs under the behavior,
    target, and regularization policies.
    """
    return _play_hands(infer_fn, tables, eta)[0]


def play_native_tables(
    choose_actions: Callable[..., Sequence[int] | np.ndarray], tables: TableBatch
) -> np.ndarray:
    """Play a hand at each table; return what every seat gains, in big blinds.

    `choose_actions` gets the same views as the `infer_fn` of `run_native_rnad_rollout`.
    """
    return _play_hands(lambda *seen: (choose_actions(*seen), [0], [0], [0]), tables, 0.0)[1]
