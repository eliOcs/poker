"""Regularized Nash Dynamics (RNaD) package."""

from .engine import (
    RNaDConfig,
    RNaDLeducPoint,
    RNaDLeducResult,
    masked_log_softmax,
    neurd_policy_loss,
    neurd_target_logits,
    train_rnad_leduc,
    vtrace_regularized_returns,
    vtrace_regularized_returns_batch,
)
from .evaluator import (
    RNaDEvalResult,
    eval_rnad_vs_blueprint,
    eval_rnad_vs_pool,
    load_rnad_checkpoint,
)
from .nlhe_trainer import NLHERNaDConfig, NLHERNaDResult, NLHERNaDRoundStats, train_rnad_nlhe
from .transformer import (
    ActionSequenceTransformer,
    collate_sequences,
    encode_action_sequence,
    encode_action_sequences_batch,
)

__all__ = [
    "ActionSequenceTransformer",
    "NLHERNaDConfig",
    "NLHERNaDResult",
    "NLHERNaDRoundStats",
    "RNaDConfig",
    "RNaDEvalResult",
    "RNaDLeducPoint",
    "RNaDLeducResult",
    "collate_sequences",
    "encode_action_sequence",
    "encode_action_sequences_batch",
    "eval_rnad_vs_blueprint",
    "eval_rnad_vs_pool",
    "load_rnad_checkpoint",
    "masked_log_softmax",
    "neurd_policy_loss",
    "neurd_target_logits",
    "train_rnad_leduc",
    "train_rnad_nlhe",
    "vtrace_regularized_returns",
    "vtrace_regularized_returns_batch",
]
