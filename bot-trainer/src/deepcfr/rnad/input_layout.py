"""Upgrades RNaD checkpoints saved when the network read fewer inputs."""

from __future__ import annotations

from typing import Any, cast

import torch
import torch.nn.functional as F

from .transformer import (
    ACTION_TOKEN_DIM,
    PRIZE_FEAT_OFFSET,
    SIX_MAX_ACTION_TOKEN_DIM,
    SIX_MAX_STATE_FEAT_DIM,
    STATE_FEAT_DIM,
)

_BEFORE_FULL_RING = (SIX_MAX_STATE_FEAT_DIM, SIX_MAX_ACTION_TOKEN_DIM)
_BEFORE_PRIZES = (PRIZE_FEAT_OFFSET, ACTION_TOKEN_DIM)


def _missing_columns(state_dict: object) -> dict[str, int]:
    weights = state_dict if isinstance(state_dict, dict) else {}
    cards, state, action = (
        weight.shape[-1] if isinstance(weight, torch.Tensor) else 0
        for weight in map(
            weights.get, ("card_branch.fc2.weight", "state_proj.weight", "action_proj.weight")
        )
    )
    if (state - cards, action) not in (_BEFORE_FULL_RING, _BEFORE_PRIZES):
        return {}
    return {
        "state_proj.weight": STATE_FEAT_DIM - (state - cards),
        "action_proj.weight": ACTION_TOKEN_DIM - action,
    }


def _with_zero_columns(
    tensors: dict[str, torch.Tensor], key: str, count: int
) -> dict[str, torch.Tensor]:
    return {**tensors, key: F.pad(tensors[key], (0, count))}


def widen_saved_inputs(payload: dict[object, object]) -> None:
    """Add zero weights for the newer inputs, so that the policy plays the older games as it did."""
    saved = cast(dict[str, Any], payload)
    for column_key, count in _missing_columns(saved.get("state_dict")).items():
        for weights in ("state_dict", "reg_state_dict", "ema_state_dict"):
            if weights in saved:
                saved[weights] = _with_zero_columns(saved[weights], column_key, count)
        if "opt_state_dict" in saved:
            states = saved["opt_state_dict"]["state"]
            param = list(saved["state_dict"]).index(column_key)
            for moment in ("exp_avg", "exp_avg_sq"):
                states[param] = _with_zero_columns(states[param], moment, count)
