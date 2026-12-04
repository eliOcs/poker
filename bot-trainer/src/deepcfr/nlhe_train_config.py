"""Settings for a Deep CFR training run on 6-max NLHE."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

import torch

from deepcfr.games.nlhe6max_state import StackMode
from deepcfr.train_state import StoragePlan, StratifiedReservoir


@dataclass(frozen=True, slots=True)
class NativeTraversal:
    chance_branches: Literal[1, 2] = 2
    turn_chance_branches: Literal[1, 2] = 1
    open_limp_pct: int = 20
    sizing_jitter_pct: int = 30

    def __post_init__(self) -> None:
        if not (0 <= self.open_limp_pct <= 100):
            raise ValueError(f"open_limp_pct must be in 0..100, got {self.open_limp_pct}")
        if not (0 <= self.sizing_jitter_pct <= 100):
            raise ValueError(f"sizing_jitter_pct must be in 0..100, got {self.sizing_jitter_pct}")


@dataclass(frozen=True, slots=True)
class PythonTraversal:
    pass


TraversalBackend = NativeTraversal | PythonTraversal


@dataclass(frozen=True, slots=True)
class WarmStartCheckpoint:
    path: str
    warm_passes: int = 6

    def __post_init__(self) -> None:
        if not self.path.strip() or self.warm_passes < 0:
            raise ValueError(
                f"invalid warm-start checkpoint: path={self.path!r}, warm_passes={self.warm_passes}"
            )


@dataclass(frozen=True, slots=True)
class ExactStateResume:
    path: str

    def __post_init__(self) -> None:
        if not self.path.strip():
            raise ValueError("resume state path must be a non-empty path")


ResumePlan = WarmStartCheckpoint | ExactStateResume | None


@dataclass
class NLHETrainConfig:
    iterations: int = 30
    traversals_per_iter: int = 2048
    traversal_batch_size: int = 512
    adv_train_steps: int = 1000
    strat_train_steps: int = 2500
    batch_size: int = 2048
    hidden_dim: int = 384
    card_embed_dim: int = 64
    num_blocks: int = 4
    lr: float = 1e-3
    min_lr_ratio: float = 0.01
    weight_decay: float = 1e-4
    adv_buffer_capacity: int = 1_500_000
    strat_buffer_capacity: int = 1_500_000
    stack_mode: StackMode = "variable"
    min_stack_bb: float = 15.0
    max_stack_bb: float = 400.0
    max_nodes_per_hand: int = 160
    traversal: TraversalBackend = field(default_factory=NativeTraversal)
    storage: StoragePlan = field(default_factory=StratifiedReservoir)
    resume: ResumePlan = None
    adv_weight_power: float = 1.0
    strat_weight_power: float = 2.0
    weighted_reservoir: bool = True
    normalize_advantages: bool = True
    use_amp: bool = True
    warm_start_adv: bool = False
    warm_start_lr_scale: float = 0.5
    seed: int = 42
    device: str = "cuda" if torch.cuda.is_available() else "cpu"
    use_cuda_graph: bool = True
