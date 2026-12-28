"""Self-play rollouts on tables sampled like in training."""

import numpy as np
import torch

from deepcfr.native.rnad_rollout import NativeRNaDBatch
from deepcfr.rnad import ActionSequenceTransformer, NLHERNaDConfig
from deepcfr.rnad.nlhe_trainer import collect_batch, sample_training_tables


def self_play(
    net: ActionSequenceTransformer,
    reg_net: ActionSequenceTransformer,
    cfg: NLHERNaDConfig,
    *,
    seed: int,
) -> NativeRNaDBatch:
    rng = np.random.default_rng(seed)
    tables = sample_training_tables(rng, cfg)
    return collect_batch(net, reg_net, tables, rng, cfg, torch.device("cpu"))
