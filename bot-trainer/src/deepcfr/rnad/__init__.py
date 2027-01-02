"""Regularized Nash Dynamics (RNaD) package."""

from .attack import train_attacker
from .distill import (
    CopiedPlay,
    RNaDDistillConfig,
    RNaDDistillResult,
    RNaDDistillRoundStats,
    Specialist,
    distill_blueprint_to_rnad,
    distill_recorded_play,
    distill_specialists_to_rnad,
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
    eval_rnad_vs_pool,
    load_rnad_checkpoint,
)
from .export import (
    RNAD_FORMAT_VERSION,
    RNAD_MAGIC,
    expected_rnad_tensor_specs,
    export_rnad_binary,
)
from .match import (
    PolicyFn,
    RNaDEvalResult,
    blueprint_policy,
    play_match,
    rnad_policy,
    score_duplicate_deals,
)
from .nlhe_trainer import (
    NLHERNaDConfig,
    NLHERNaDResult,
    NLHERNaDRoundStats,
    read_rnad_checkpoint,
    train_rnad_nlhe,
)
from .transformer import (
    ActionSequenceTransformer,
    collate_sequences,
    encode_action_sequence,
    encode_action_sequences_batch,
)

__all__ = [
    "RNAD_FORMAT_VERSION",
    "RNAD_MAGIC",
    "ActionSequenceTransformer",
    "CopiedPlay",
    "NLHERNaDConfig",
    "NLHERNaDResult",
    "NLHERNaDRoundStats",
    "PolicyFn",
    "RNaDConfig",
    "RNaDDistillConfig",
    "RNaDDistillResult",
    "RNaDDistillRoundStats",
    "RNaDEvalResult",
    "RNaDLeducPoint",
    "RNaDLeducResult",
    "Specialist",
    "blueprint_policy",
    "collate_sequences",
    "distill_blueprint_to_rnad",
    "distill_recorded_play",
    "distill_specialists_to_rnad",
    "encode_action_sequence",
    "encode_action_sequences_batch",
    "eval_rnad_vs_pool",
    "expected_rnad_tensor_specs",
    "export_rnad_binary",
    "load_rnad_checkpoint",
    "masked_log_softmax",
    "neurd_policy_loss",
    "neurd_target_logits",
    "play_match",
    "read_rnad_checkpoint",
    "reconstruct_nlhe_features",
    "rnad_policy",
    "score_duplicate_deals",
    "train_attacker",
    "train_rnad_leduc",
    "train_rnad_nlhe",
    "vtrace_regularized_returns",
    "vtrace_regularized_returns_batch",
]
