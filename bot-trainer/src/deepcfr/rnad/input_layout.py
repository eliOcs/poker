"""Upgrades RNaD checkpoints saved when the network only read six-seat tables."""

from __future__ import annotations

from typing import Any, cast

import torch
import torch.nn.functional as F

from .transformer import (
    ACTION_TOKEN_DIM,
    SIX_MAX_ACTION_TOKEN_DIM,
    SIX_MAX_STATE_FEAT_DIM,
    STATE_FEAT_DIM,
)

_ADDED_COLUMNS = {
    "state_proj.weight": STATE_FEAT_DIM - SIX_MAX_STATE_FEAT_DIM,
    "action_proj.weight": ACTION_TOKEN_DIM - SIX_MAX_ACTION_TOKEN_DIM,
}


def _reads_six_max_tokens(state_dict: object) -> bool:
    weight = state_dict.get("action_proj.weight") if isinstance(state_dict, dict) else None
    return isinstance(weight, torch.Tensor) and weight.shape[-1] == SIX_MAX_ACTION_TOKEN_DIM


def _with_zero_columns(
    tensors: dict[str, torch.Tensor], key: str, count: int
) -> dict[str, torch.Tensor]:
    return {**tensors, key: F.pad(tensors[key], (0, count))}


def widen_saved_inputs(payload: dict[object, object]) -> None:
    """Add zero weights for the newer inputs, so that the policy plays six-max as it did."""
    saved = cast(dict[str, Any], payload)
    if not _reads_six_max_tokens(saved.get("state_dict")):
        return
    param_names = list(saved["state_dict"])
    for column_key, count in _ADDED_COLUMNS.items():
        for weights in ("state_dict", "reg_state_dict", "ema_state_dict"):
            if weights in saved:
                saved[weights] = _with_zero_columns(saved[weights], column_key, count)
        if "opt_state_dict" in saved:
            param, states = param_names.index(column_key), saved["opt_state_dict"]["state"]
            for moment in ("exp_avg", "exp_avg_sq"):
                states[param] = _with_zero_columns(states[param], moment, count)
