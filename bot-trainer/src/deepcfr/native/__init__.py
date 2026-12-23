"""Auto-compiled C++17 + OpenMP traversal accelerator for 6-max Deep CFR."""

from __future__ import annotations

import ctypes
import os
import subprocess
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    # ctypes exposes no public aliases for its pointer and CFUNCTYPE callback classes.
    from ctypes import (
        _CFunctionType as CCallback,  # pyright: ignore[reportPrivateUsage]
        _Pointer as CPointer,  # pyright: ignore[reportPrivateUsage]
    )
else:
    CPointer = object

import numpy as np

from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import NUM_ACTIONS
from deepcfr.games.cards import CardId
from deepcfr.games.nlhe6max_state import BIG_BLIND, StackMode

_DIR = Path(__file__).resolve().parent


@dataclass(frozen=True, slots=True)
class _NativeBuild:
    lib_name: str
    compiler_flags: tuple[str, ...]


_OPTIMIZED_BUILD = _NativeBuild("libfast_trav.so", ("-O3", "-march=native"))
_SANITIZED_BUILD = _NativeBuild(
    "libfast_trav-sanitized.so",
    (
        "-O1",
        "-g",
        "-fno-omit-frame-pointer",
        "-fsanitize=address,undefined",
        "-fno-sanitize-recover=all",
        "-D_GLIBCXX_ASSERTIONS",
    ),
)
_BUILD = _SANITIZED_BUILD if os.environ.get("DEEPCFR_NATIVE_SANITIZE") == "1" else _OPTIMIZED_BUILD
_LIB_PATH = _DIR / _BUILD.lib_name
_lib: ctypes.CDLL | None = None

_F32_PTR = ctypes.POINTER(ctypes.c_float)
_U8_PTR = ctypes.POINTER(ctypes.c_uint8)
_I32_PTR = ctypes.POINTER(ctypes.c_int32)
_I64_PTR = ctypes.POINTER(ctypes.c_int64)
_INFER_CB_TYPE = ctypes.CFUNCTYPE(ctypes.c_int32, ctypes.c_int32, _F32_PTR, _U8_PTR, _F32_PTR)
_WAVE_CB_TYPE = ctypes.CFUNCTYPE(
    ctypes.c_int32,
    ctypes.c_int64,
    _F32_PTR,
    _U8_PTR,
    _F32_PTR,
    ctypes.c_int64,
    _F32_PTR,
    _U8_PTR,
    _F32_PTR,
    ctypes.c_float,
)
_SampleTriplet = tuple[np.ndarray, np.ndarray, np.ndarray]


_NATIVE_SOURCE_NAMES = [
    "deal.cpp",
    "fast_trav.cpp",
    "features.cpp",
    "hand_eval.cpp",
    "hand_rules.cpp",
    "rnad_rollout.cpp",
    "deal.hpp",
    "features.hpp",
    "hand_eval.hpp",
    "hand_rules.hpp",
    "hand_state.hpp",
    "poker.hpp",
    "rng.hpp",
    "traversal.hpp",
]
_NATIVE_SOURCES = tuple(_DIR / name for name in _NATIVE_SOURCE_NAMES)


def _library_is_stale(library: Path, sources: Sequence[Path]) -> bool:
    newest_source = max(path.stat().st_mtime for path in sources)
    return not library.exists() or library.stat().st_mtime < newest_source


def build_native(force: bool = False) -> Path:
    if not force and not _library_is_stale(_LIB_PATH, _NATIVE_SOURCES):
        return _LIB_PATH
    cmd = [
        "g++",
        *_BUILD.compiler_flags,
        *["-fopenmp", "-shared", "-fPIC", "-std=c++17"],
        *(str(p) for p in _NATIVE_SOURCES if p.suffix == ".cpp"),
        "-o",
        str(_LIB_PATH),
    ]
    subprocess.run(cmd, check=True)
    return _LIB_PATH


class _TraversalParams(ctypes.Structure):
    _fields_ = (
        ("num_traversals", ctypes.c_int32),
        ("batch_size", ctypes.c_int32),
        ("stack_mode", ctypes.c_int32),
        ("min_stack_bb", ctypes.c_float),
        ("max_stack_bb", ctypes.c_float),
        ("max_nodes_per_hand", ctypes.c_int32),
        ("chance_branches", ctypes.c_int32),
        ("turn_chance_branches", ctypes.c_int32),
        ("open_limp_pct", ctypes.c_int32),
        ("sizing_jitter_pct", ctypes.c_int32),
        ("hu_pct", ctypes.c_int32),
        ("shorthanded_pct", ctypes.c_int32),
        ("seed", ctypes.c_uint64),
        ("on_policy", ctypes.c_int32),
        ("single_opponent", ctypes.c_int32),
        ("frozen", _INFER_CB_TYPE),
    )


def _resolve_library_path() -> Path:
    override = os.environ.get("DEEPCFR_NATIVE_LIB")
    if override:
        path = Path(override).resolve()
        if not path.is_file():
            raise FileNotFoundError(f"DEEPCFR_NATIVE_LIB does not exist: {path}")
        return path
    return build_native(force=False)


def get_native_lib() -> ctypes.CDLL:
    global _lib
    if _lib is not None:
        return _lib
    lib = ctypes.CDLL(str(_resolve_library_path()))

    lib.eval_7cards_c.argtypes = [_I32_PTR, ctypes.c_int32, _I32_PTR]
    lib.eval_7cards_c.restype = None

    lib.hand_strength_pct_c.argtypes = [ctypes.c_int32, ctypes.c_int32, _I32_PTR, ctypes.c_int32]
    lib.hand_strength_pct_c.restype = ctypes.c_float

    lib.traversal_params_size_c.argtypes = []
    lib.traversal_params_size_c.restype = ctypes.c_int64
    native_size = lib.traversal_params_size_c()
    if native_size != ctypes.sizeof(_TraversalParams):
        raise RuntimeError(
            f"TraversalParams is {native_size} bytes in C++ but "
            f"{ctypes.sizeof(_TraversalParams)} bytes in Python"
        )

    lib.run_traversals_c.argtypes = [ctypes.POINTER(_TraversalParams), _INFER_CB_TYPE]
    lib.run_traversals_c.restype = ctypes.c_void_p

    lib.stream_traversals_c.argtypes = [
        ctypes.POINTER(_TraversalParams),
        _INFER_CB_TYPE,
        _WAVE_CB_TYPE,
        _I64_PTR,
        _I64_PTR,
        _I64_PTR,
    ]
    lib.stream_traversals_c.restype = ctypes.c_int32

    f32_pptr, u8_pptr = ctypes.POINTER(_F32_PTR), ctypes.POINTER(_U8_PTR)
    lib.get_batch_result_c.argtypes = [
        ctypes.c_void_p,
        _I64_PTR,
        _I64_PTR,
        f32_pptr,
        u8_pptr,
        f32_pptr,
        _I64_PTR,
        f32_pptr,
        u8_pptr,
        f32_pptr,
    ]
    lib.get_batch_result_c.restype = None

    lib.free_batch_result_c.argtypes = [ctypes.c_void_p]
    lib.free_batch_result_c.restype = None

    _lib = lib
    return lib


def eval_7cards_native(cards: np.ndarray) -> np.ndarray:
    if cards.ndim != 2 or cards.shape[1] != 7:
        raise ValueError(f"cards must have shape (N, 7), got {cards.shape}")
    if not np.issubdtype(cards.dtype, np.integer):
        raise ValueError(f"cards must have an integer dtype, got {cards.dtype}")
    if cards.size > 0 and (int(cards.min()) < 0 or int(cards.max()) >= 52):
        raise ValueError("card IDs must be in range 0..51")
    lib = get_native_lib()
    c = np.ascontiguousarray(cards, dtype=np.int32)
    n = c.shape[0]
    out = np.empty(n, dtype=np.int32)
    if n == 0:
        return out
    lib.eval_7cards_c(c.ctypes.data_as(_I32_PTR), n, out.ctypes.data_as(_I32_PTR))
    return out


def hand_strength_pct_native(hole: tuple[CardId, CardId], vis_board: Sequence[CardId]) -> float:
    vis = len(vis_board)
    if vis not in (3, 4, 5):
        raise ValueError(f"Expected 3, 4, or 5 visible board cards, got {vis}")
    c0, c1 = int(hole[0]), int(hole[1])
    board_ints = [int(b) for b in vis_board]
    if not (0 <= c0 < 52 and 0 <= c1 < 52) or any(not (0 <= b < 52) for b in board_ints):
        raise ValueError("card IDs must be in range 0..51")
    if len({c0, c1, *board_ints}) != 2 + vis:
        raise ValueError("hole and board cards must be distinct")
    b_ptr = np.ascontiguousarray(board_ints, dtype=np.int32).ctypes.data_as(_I32_PTR)
    return float(get_native_lib().hand_strength_pct_c(c0, c1, b_ptr, int(vis)))


_MAX_INT32 = (1 << 31) - 1
_MAX_STACK_BB = float(_MAX_INT32 // (16 * BIG_BLIND))
_STACK_MODE_TO_INT: dict[StackMode, int] = {"fixed": 0, "variable": 1}


def _empty_sample_triplet() -> _SampleTriplet:
    return (
        np.empty((0, NLHE_FEATURE_DIM), dtype=np.float32),
        np.empty((0, NUM_ACTIONS), dtype=np.bool_),
        np.empty((0, NUM_ACTIONS), dtype=np.float32),
    )


def _view_sample_triplet(
    n: int,
    feats_ptr: CPointer[ctypes.c_float],
    masks_ptr: CPointer[ctypes.c_uint8],
    vals_ptr: CPointer[ctypes.c_float],
    *,
    copy: bool,
) -> _SampleTriplet:
    if n <= 0:
        return _empty_sample_triplet()
    f = np.ctypeslib.as_array(feats_ptr, shape=(n, NLHE_FEATURE_DIM))
    m = np.ctypeslib.as_array(masks_ptr, shape=(n, NUM_ACTIONS)).view(np.bool_)
    v = np.ctypeslib.as_array(vals_ptr, shape=(n, NUM_ACTIONS))
    if copy:
        return f.copy(), m.copy(), v.copy()
    return f, m, v


_TraversalStats = dict[str, int]
_CallbackErrors = list[BaseException]


def _traversal_params(
    *,
    num_traversals: int,
    batch_size: int,
    stack_mode: StackMode,
    min_stack_bb: float,
    max_stack_bb: float,
    max_nodes_per_hand: int,
    chance_branches: Literal[1, 2],
    turn_chance_branches: Literal[1, 2],
    open_limp_pct: int,
    sizing_jitter_pct: int,
    hu_pct: int = 0,
    shorthanded_pct: int = 0,
    seed: int,
    on_policy: bool = False,
) -> _TraversalParams:
    if not (0 <= num_traversals <= _MAX_INT32):
        raise ValueError(f"num_traversals must be in 0..{_MAX_INT32}, got {num_traversals}")
    if not (1 <= batch_size <= _MAX_INT32):
        raise ValueError(f"batch_size must be in 1..{_MAX_INT32}, got {batch_size}")
    if not (1 <= max_nodes_per_hand <= _MAX_INT32):
        raise ValueError(f"max_nodes_per_hand must be in 1..{_MAX_INT32}, got {max_nodes_per_hand}")
    for name, pct in (
        ("open_limp_pct", open_limp_pct),
        ("sizing_jitter_pct", sizing_jitter_pct),
        ("hu_pct", hu_pct),
        ("shorthanded_pct", shorthanded_pct),
    ):
        if not (0 <= pct <= 100):
            raise ValueError(f"{name} must be in 0..100, got {pct}")
    if hu_pct + shorthanded_pct > 100:
        raise ValueError(f"hu_pct + shorthanded_pct must be <= 100, got {hu_pct + shorthanded_pct}")
    if not (
        np.isfinite(min_stack_bb)
        and np.isfinite(max_stack_bb)
        and 0.0 < min_stack_bb <= max_stack_bb <= _MAX_STACK_BB
    ):
        raise ValueError(
            f"Expected 0 < min_stack_bb <= max_stack_bb <= {_MAX_STACK_BB:.0f}, "
            f"got {min_stack_bb}..{max_stack_bb}"
        )
    return _TraversalParams(
        num_traversals=num_traversals,
        batch_size=batch_size,
        stack_mode=_STACK_MODE_TO_INT[stack_mode],
        min_stack_bb=min_stack_bb,
        max_stack_bb=max_stack_bb,
        max_nodes_per_hand=max_nodes_per_hand,
        chance_branches=chance_branches,
        turn_chance_branches=turn_chance_branches,
        open_limp_pct=open_limp_pct,
        sizing_jitter_pct=sizing_jitter_pct,
        hu_pct=hu_pct,
        shorthanded_pct=shorthanded_pct,
        seed=seed & 0xFFFFFFFFFFFFFFFF,
        on_policy=int(on_policy),
    )


def _infer_callback(
    infer_fn: Callable[[np.ndarray, np.ndarray], np.ndarray], errors: _CallbackErrors
) -> CCallback:
    def _infer_cb(
        n: int,
        feats_ptr: CPointer[ctypes.c_float],
        masks_ptr: CPointer[ctypes.c_uint8],
        probs_ptr: CPointer[ctypes.c_float],
    ) -> int:
        try:
            feats_view = np.ctypeslib.as_array(feats_ptr, shape=(n, NLHE_FEATURE_DIM))
            masks_view = np.ctypeslib.as_array(masks_ptr, shape=(n, NUM_ACTIONS)).view(np.bool_)
            probs_out = np.ctypeslib.as_array(probs_ptr, shape=(n, NUM_ACTIONS))
            probs = infer_fn(feats_view, masks_view)
            probs_arr = np.asarray(probs, dtype=np.float32)
            if probs_arr.shape != (n, NUM_ACTIONS):
                raise ValueError(
                    f"infer_fn returned shape {probs_arr.shape}, expected {(n, NUM_ACTIONS)}"
                )
            np.copyto(probs_out, probs_arr, casting="no")
            return 0
        # Exceptions cannot unwind across the C++ ctypes callback boundary; callers re-raise.
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)
            return 1

    return _INFER_CB_TYPE(_infer_cb)


def _wave_callback(
    wave_fn: Callable[[_SampleTriplet, _SampleTriplet], None],
    errors: _CallbackErrors,
    on_wave_ev: Callable[[float], None] | None = None,
) -> CCallback:
    def _wave_cb(
        adv_n: int,
        adv_f: CPointer[ctypes.c_float],
        adv_m: CPointer[ctypes.c_uint8],
        adv_r: CPointer[ctypes.c_float],
        strat_n: int,
        strat_f: CPointer[ctypes.c_float],
        strat_m: CPointer[ctypes.c_uint8],
        strat_p: CPointer[ctypes.c_float],
        mean_root_bb: float,
    ) -> int:
        try:
            if on_wave_ev is not None:
                on_wave_ev(float(mean_root_bb))
            wave_fn(
                _view_sample_triplet(int(adv_n), adv_f, adv_m, adv_r, copy=False),
                _view_sample_triplet(int(strat_n), strat_f, strat_m, strat_p, copy=False),
            )
            return 0
        # Exceptions cannot unwind across the C++ ctypes callback boundary; callers re-raise.
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)
            return 1

    return _WAVE_CB_TYPE(_wave_cb)


def _stream_native_traversals(
    lib: ctypes.CDLL,
    params: _TraversalParams,
    infer_fn: Callable[[np.ndarray, np.ndarray], np.ndarray],
    wave_fn: Callable[[_SampleTriplet, _SampleTriplet], None],
    frozen: Callable[[np.ndarray, np.ndarray], np.ndarray] | None = None,
    on_wave_ev: Callable[[float], None] | None = None,
) -> _TraversalStats:
    errors: _CallbackErrors = []
    infer_cb = _infer_callback(infer_fn, errors)
    if frozen is not None:
        params.frozen = _infer_callback(frozen, errors)
    wave_cb = _wave_callback(wave_fn, errors, on_wave_ev)
    n_nodes, adv_n, strat_n = ctypes.c_int64(), ctypes.c_int64(), ctypes.c_int64()
    rc = lib.stream_traversals_c(
        ctypes.byref(params),
        infer_cb,
        wave_cb,
        ctypes.byref(n_nodes),
        ctypes.byref(adv_n),
        ctypes.byref(strat_n),
    )
    if errors:
        raise errors[0]
    if rc != 0:
        raise RuntimeError("native traversal failed")
    return {
        "nodes_visited": int(n_nodes.value),
        "adv_samples": int(adv_n.value),
        "strat_samples": int(strat_n.value),
    }


def _collect_native_traversals(
    lib: ctypes.CDLL,
    params: _TraversalParams,
    infer_fn: Callable[[np.ndarray, np.ndarray], np.ndarray],
) -> tuple[_SampleTriplet, _SampleTriplet, _TraversalStats]:
    errors: _CallbackErrors = []
    infer_cb = _infer_callback(infer_fn, errors)
    handle = lib.run_traversals_c(ctypes.byref(params), infer_cb)
    if errors:
        raise errors[0]
    if not handle:
        raise RuntimeError("native traversal failed")

    try:
        n_nodes, adv_n, strat_n = ctypes.c_int64(), ctypes.c_int64(), ctypes.c_int64()
        adv_f, adv_m, adv_r = _F32_PTR(), _U8_PTR(), _F32_PTR()
        strat_f, strat_m, strat_p = _F32_PTR(), _U8_PTR(), _F32_PTR()
        lib.get_batch_result_c(
            handle,
            ctypes.byref(n_nodes),
            ctypes.byref(adv_n),
            ctypes.byref(adv_f),
            ctypes.byref(adv_m),
            ctypes.byref(adv_r),
            ctypes.byref(strat_n),
            ctypes.byref(strat_f),
            ctypes.byref(strat_m),
            ctypes.byref(strat_p),
        )
        na, ns = int(adv_n.value), int(strat_n.value)
        return (
            _view_sample_triplet(na, adv_f, adv_m, adv_r, copy=True),
            _view_sample_triplet(ns, strat_f, strat_m, strat_p, copy=True),
            {"nodes_visited": int(n_nodes.value), "adv_samples": na, "strat_samples": ns},
        )
    finally:
        lib.free_batch_result_c(handle)


def run_native_traversals(
    infer_fn: Callable[[np.ndarray, np.ndarray], np.ndarray],
    *,
    num_traversals: int,
    batch_size: int,
    stack_mode: StackMode = "variable",
    min_stack_bb: float = 20.0,
    max_stack_bb: float = 200.0,
    max_nodes_per_hand: int = 160,
    chance_branches: Literal[1, 2] = 2,
    turn_chance_branches: Literal[1, 2] = 1,
    open_limp_pct: int = 0,
    sizing_jitter_pct: int = 0,
    hu_pct: int = 0,
    seed: int = 42,
) -> tuple[_SampleTriplet, _SampleTriplet, dict[str, int]]:
    """Run batched External-Sampling traversals in C++/OpenMP with GPU inference callback."""
    params = _traversal_params(
        num_traversals=num_traversals,
        batch_size=batch_size,
        stack_mode=stack_mode,
        min_stack_bb=min_stack_bb,
        max_stack_bb=max_stack_bb,
        max_nodes_per_hand=max_nodes_per_hand,
        chance_branches=chance_branches,
        turn_chance_branches=turn_chance_branches,
        open_limp_pct=open_limp_pct,
        sizing_jitter_pct=sizing_jitter_pct,
        hu_pct=hu_pct,
        seed=seed,
    )
    return _collect_native_traversals(get_native_lib(), params, infer_fn)


def stream_native_traversals(
    infer_fn: Callable[[np.ndarray, np.ndarray], np.ndarray],
    on_wave: Callable[[_SampleTriplet, _SampleTriplet], None],
    *,
    num_traversals: int,
    batch_size: int,
    stack_mode: StackMode = "variable",
    min_stack_bb: float = 20.0,
    max_stack_bb: float = 200.0,
    max_nodes_per_hand: int = 160,
    chance_branches: Literal[1, 2] = 2,
    turn_chance_branches: Literal[1, 2] = 1,
    open_limp_pct: int = 0,
    sizing_jitter_pct: int = 0,
    hu_pct: int = 0,
    seed: int = 42,
) -> dict[str, int]:
    """Stream each native traversal wave via zero-copy views so C++/NumPy RAM stays O(batch_size)."""
    params = _traversal_params(
        num_traversals=num_traversals,
        batch_size=batch_size,
        stack_mode=stack_mode,
        min_stack_bb=min_stack_bb,
        max_stack_bb=max_stack_bb,
        max_nodes_per_hand=max_nodes_per_hand,
        chance_branches=chance_branches,
        turn_chance_branches=turn_chance_branches,
        open_limp_pct=open_limp_pct,
        sizing_jitter_pct=sizing_jitter_pct,
        hu_pct=hu_pct,
        seed=seed,
    )
    return _stream_native_traversals(get_native_lib(), params, infer_fn, on_wave)


def stream_policy_rollouts(
    infer_fn: Callable[[np.ndarray, np.ndarray], np.ndarray],
    on_wave: Callable[[_SampleTriplet], None],
    *,
    num_traversals: int,
    batch_size: int,
    seed: int,
    min_stack_bb: float = 20.0,
    max_stack_bb: float = 200.0,
    home_game: bool = False,
    sizing_jitter_pct: int = 0,
    hu_pct: int = 0,
    shorthanded_pct: int = 0,
    frozen: Callable[[np.ndarray, np.ndarray], np.ndarray] | None = None,
    single_opponent: bool = False,
    on_wave_ev: Callable[[float], None] | None = None,
) -> dict[str, int]:
    """Compare every legal action, expanding only the sampled continuation at later decisions."""
    params = _traversal_params(
        num_traversals=num_traversals,
        batch_size=batch_size,
        stack_mode="variable",
        min_stack_bb=min_stack_bb,
        max_stack_bb=max_stack_bb,
        max_nodes_per_hand=_MAX_INT32,
        chance_branches=1,
        turn_chance_branches=1,
        open_limp_pct=25 if home_game else 0,
        sizing_jitter_pct=max(sizing_jitter_pct, 25) if home_game else sizing_jitter_pct,
        hu_pct=hu_pct,
        shorthanded_pct=shorthanded_pct,
        seed=seed,
        on_policy=True,
    )
    params.single_opponent = int(single_opponent)
    return _stream_native_traversals(
        get_native_lib(), params, infer_fn, lambda adv, _: on_wave(adv), frozen, on_wave_ev
    )
