from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal

import numpy as np
import torch

from deepcfr.features import NLHE_FEATURE_DIM, encode_states_batch
from deepcfr.games.abstraction import NUM_ACTIONS, LegalActionSet
from deepcfr.games.nlhe6max_state import NUM_SEATS, NLHEState
from deepcfr.networks import NLHEDeepCFRNet, masked_softmax, regret_matching
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.train_state import atomic_torch_save

PolicyMode = Literal["strategy", "advantage"]
StateDictKey = Literal["strategy_state_dict", "advantage_state_dict"]


@dataclass(frozen=True, slots=True)
class _PolicyModeSpec:
    state_dict_key: StateDictKey
    to_probs: Callable[[torch.Tensor, torch.Tensor], torch.Tensor]


_POLICY_MODE_SPECS: dict[PolicyMode, _PolicyModeSpec] = {
    "strategy": _PolicyModeSpec("strategy_state_dict", masked_softmax),
    "advantage": _PolicyModeSpec("advantage_state_dict", regret_matching),
}


class DeepCFRPolicy:
    """Inference wrapper around a trained NLHEDeepCFRNet (Strategy Net or Advantage Net)."""

    def __init__(
        self,
        model: NLHEDeepCFRNet,
        mode: PolicyMode = "strategy",
        device: torch.device | str = "cpu",
    ) -> None:
        self.mode: PolicyMode = mode
        self.device = torch.device(device)
        self.model = model.to(self.device)
        self.model.eval()

    @torch.no_grad()
    def predict_batch_with_legals(
        self, states: list[NLHEState], legals: list[LegalActionSet]
    ) -> np.ndarray:
        masks = [legal.mask() for legal in legals]
        feats_np = encode_states_batch(states, legals)
        x = torch.from_numpy(feats_np).to(device=self.device, dtype=torch.float32)
        m_t = torch.from_numpy(np.asarray(masks, dtype=np.bool_)).to(device=self.device)
        out = self.model(x)
        probs = _POLICY_MODE_SPECS[self.mode].to_probs(out, m_t)
        return probs.cpu().numpy()

    @torch.no_grad()
    def predict_batch(self, states: list[NLHEState]) -> np.ndarray:
        legals = [st.legal_actions() for st in states]
        return self.predict_batch_with_legals(states, legals)

    def predict_one(self, state: NLHEState) -> tuple[np.ndarray, LegalActionSet]:
        if state.num_seats > NUM_SEATS:
            raise ValueError(f"the blueprint plays at most {NUM_SEATS} seats")
        if state.stakes is not None:
            raise ValueError("the blueprint does not play for prizes")
        legal = state.legal_actions()
        probs = self.predict_batch_with_legals([state], [legal])[0]
        return probs, legal


def _require_pos_int(d: Mapping[str, object], key: str) -> int:
    v = d.get(key)
    if isinstance(v, bool) or not isinstance(v, int) or v <= 0:
        raise ValueError(f"checkpoint arch.{key} must be a positive integer, got {v!r}")
    return v


def save_checkpoint(
    path: str | Path,
    *,
    strategy_net: NLHEDeepCFRNet,
    advantage_net: NLHEDeepCFRNet,
    config: NLHETrainConfig,
    iteration: int,
    metrics: dict[str, object] | None = None,
) -> None:
    atomic_torch_save(
        {
            "version": 1,
            "iteration": iteration,
            "config": asdict(config),
            "arch": {
                "feature_dim": strategy_net.feature_dim,
                "num_actions": strategy_net.num_actions,
                "hidden_dim": strategy_net.hidden_dim,
                "card_embed_dim": strategy_net.card_embed_dim,
                "num_blocks": strategy_net.num_blocks,
            },
            "strategy_state_dict": strategy_net.state_dict(),
            "advantage_state_dict": advantage_net.state_dict(),
            "metrics": metrics or {},
        },
        path,
    )


@dataclass(frozen=True, slots=True)
class CheckpointMetadata:
    version: Literal[1]
    iteration: int
    feature_dim: int
    num_actions: int
    hidden_dim: int
    card_embed_dim: int
    num_blocks: int


def load_policy(
    path: str | Path,
    *,
    device: str | torch.device = "cpu",
    mode: PolicyMode = "strategy",
) -> tuple[DeepCFRPolicy, CheckpointMetadata]:
    ckpt = torch.load(Path(path), map_location=device, weights_only=True)
    return policy_from_checkpoint(ckpt, device=device, mode=mode)


def policy_from_checkpoint(
    ckpt: object, *, device: str | torch.device, mode: PolicyMode
) -> tuple[DeepCFRPolicy, CheckpointMetadata]:
    if not isinstance(ckpt, dict):
        raise ValueError("checkpoint must be a mapping")
    version = ckpt.get("version")
    if isinstance(version, bool) or not isinstance(version, int) or version != 1:
        raise ValueError(f"unsupported checkpoint version: {version!r}")
    iteration = ckpt.get("iteration")
    if isinstance(iteration, bool) or not isinstance(iteration, int) or iteration < 0:
        raise ValueError(f"checkpoint iteration must be a non-negative integer, got {iteration!r}")
    arch = ckpt.get("arch")
    if not isinstance(arch, dict):
        raise ValueError("checkpoint is missing arch metadata")
    feature_dim = _require_pos_int(arch, "feature_dim")
    num_actions = _require_pos_int(arch, "num_actions")
    if feature_dim != NLHE_FEATURE_DIM:
        raise ValueError(f"checkpoint feature_dim {feature_dim} != expected {NLHE_FEATURE_DIM}")
    if num_actions != NUM_ACTIONS:
        raise ValueError(f"checkpoint num_actions {num_actions} != expected {NUM_ACTIONS}")
    hidden_dim = _require_pos_int(arch, "hidden_dim")
    card_embed_dim = _require_pos_int(arch, "card_embed_dim")
    num_blocks = _require_pos_int(arch, "num_blocks")

    state_key = _POLICY_MODE_SPECS[mode].state_dict_key
    state_dict = ckpt.get(state_key)
    if not isinstance(state_dict, dict):
        raise ValueError(f"checkpoint is missing {state_key}")

    net = NLHEDeepCFRNet(
        feature_dim=feature_dim,
        num_actions=num_actions,
        hidden_dim=hidden_dim,
        card_embed_dim=card_embed_dim,
        num_blocks=num_blocks,
    )
    net.load_state_dict(state_dict)
    for param_name, tensor in net.state_dict().items():
        if not torch.isfinite(tensor).all():
            raise ValueError(f"checkpoint parameter {param_name!r} contains non-finite values")
    meta = CheckpointMetadata(
        version=1,
        iteration=iteration,
        feature_dim=feature_dim,
        num_actions=num_actions,
        hidden_dim=hidden_dim,
        card_embed_dim=card_embed_dim,
        num_blocks=num_blocks,
    )
    return DeepCFRPolicy(net, mode=mode, device=device), meta


def _pad_bet_input(state_dict: dict[str, object], old_dim: int, pad_cols: int) -> dict[str, object]:
    weight = state_dict.get("bet_fc1.weight")
    if not isinstance(weight, torch.Tensor) or weight.ndim != 2 or weight.shape[1] != old_dim - 7:
        raise ValueError(f"checkpoint bet_fc1.weight width does not match feature_dim {old_dim}")
    zeros = torch.zeros((weight.shape[0], pad_cols), dtype=weight.dtype)
    return {**state_dict, "bet_fc1.weight": torch.cat([weight, zeros], dim=1)}


def expand_checkpoint_features(src: str | Path, dst: str | Path) -> tuple[int, int]:
    """Zero-pad bet_fc1.weight columns so an older checkpoint matches NLHE_FEATURE_DIM."""
    src_path, dst_path = Path(src), Path(dst)
    if src_path.resolve() == dst_path.resolve():
        raise ValueError("expand-checkpoint requires a separate output checkpoint")
    ckpt = torch.load(src_path, map_location="cpu", weights_only=True)
    if not isinstance(ckpt, dict) or not isinstance(ckpt.get("arch"), dict):
        raise ValueError("checkpoint must be a mapping with arch metadata")
    arch = dict(ckpt["arch"])
    old_dim = _require_pos_int(arch, "feature_dim")
    if old_dim >= NLHE_FEATURE_DIM:
        raise ValueError(
            f"checkpoint feature_dim {old_dim} cannot be expanded to {NLHE_FEATURE_DIM}"
        )
    pad_cols = NLHE_FEATURE_DIM - old_dim
    upgraded = {**ckpt, "arch": {**arch, "feature_dim": NLHE_FEATURE_DIM}}
    for key in ("strategy_state_dict", "advantage_state_dict"):
        sd = ckpt.get(key)
        if not isinstance(sd, dict):
            raise ValueError(f"checkpoint is missing {key}")
        upgraded[key] = _pad_bet_input(sd, old_dim, pad_cols)
    policy_from_checkpoint(upgraded, device="cpu", mode="strategy")
    policy_from_checkpoint(upgraded, device="cpu", mode="advantage")
    atomic_torch_save(upgraded, dst_path)
    return old_dim, NLHE_FEATURE_DIM
