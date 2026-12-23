"""Regularized Nash Dynamics (RNaD) package."""

from .distill import (
    RNaDDistillConfig,
    RNaDDistillResult,
    RNaDDistillRoundStats,
    distill_blueprint_to_rnad,
    reconstruct_nlhe_features,
)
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
    "RNaDDistillConfig",
    "RNaDDistillResult",
    "RNaDDistillRoundStats",
    "RNaDEvalResult",
    "RNaDLeducPoint",
    "RNaDLeducResult",
    "collate_sequences",
    "distill_blueprint_to_rnad",
    "encode_action_sequence",
    "encode_action_sequences_batch",
    "eval_rnad_vs_blueprint",
    "eval_rnad_vs_pool",
    "load_rnad_checkpoint",
    "masked_log_softmax",
    "neurd_policy_loss",
    "neurd_target_logits",
    "reconstruct_nlhe_features",
    "train_rnad_leduc",
    "train_rnad_nlhe",
    "vtrace_regularized_returns",
    "vtrace_regularized_returns_batch",
]
