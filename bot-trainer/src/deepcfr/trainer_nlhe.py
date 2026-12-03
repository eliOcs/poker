"""Batched GPU Deep CFR trainer for 6-max variable-stack NLHE."""

from __future__ import annotations

import functools
import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal, TypedDict

import numpy as np
import torch
from numpy.typing import NDArray

from deepcfr.evaluator import sample_abstract_actions
from deepcfr.features import (
    NLHE_FEATURE_DIM,
    POSITION_OFFSET,
    SCALAR_OFFSET,
    STREET_OFFSET,
    encode_states_batch,
)
from deepcfr.games.abstraction import NUM_ACTIONS, AbstractActionId, LegalActionSet
from deepcfr.games.nlhe6max import (
    BIG_BLIND,
    NUM_SEATS,
    NLHEState,
    StackMode,
    TerminalPhase,
    apply_abstract_action,
    sample_random_hands,
)
from deepcfr.networks import NLHEDeepCFRNet, masked_softmax, regret_matching, train_network
from deepcfr.reservoir import ReservoirBuffer, StratifiedReservoirBuffer, TrainingBuffer
from deepcfr.train_state import (
    TRAIN_STATE_FILENAME,
    BaseIterLogDict,
    DistilledCheckpoints as DistilledCheckpoints,
    DistilledIterLogDict,
    IterLogDict as IterLogDict,
    ReservoirStratProfile as ReservoirStratProfile,
    RestoredTrainingState,
    SavedStrategyRecord,
    StandardCheckpoints as StandardCheckpoints,
    StoragePlan as StoragePlan,
    StratifiedReservoir as StratifiedReservoir,
    StratIterLogDict,
    UniformReservoir as UniformReservoir,
    atomic_torch_save,
    load_training_state,
    save_training_state,
)

CompletedTrainSummaryDict = TypedDict(
    "CompletedTrainSummaryDict",
    {
        "completed_iteration": int,
        "target_iterations": int,
        "stopped_early": Literal[False],
        "total_sec": float,
        "strat_train_sec": float,
        "final_strat_loss": float,
        "total_traversals": int,
        "total_nodes": int,
        "adv_buf_size": int,
        "strat_buf_size": int,
        "iter_logs": list[IterLogDict],
    },
)
StoppedTrainSummaryDict = TypedDict(
    "StoppedTrainSummaryDict",
    {
        "completed_iteration": int,
        "target_iterations": int,
        "stopped_early": Literal[True],
        "total_sec": float,
        "strat_train_sec": float,
        "final_strat_loss": float | None,
        "total_traversals": int,
        "total_nodes": int,
        "adv_buf_size": int,
        "strat_buf_size": int,
        "iter_logs": list[IterLogDict],
    },
)
TrainSummaryDict = CompletedTrainSummaryDict | StoppedTrainSummaryDict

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


_FEATURE_LOG_SCALE = 5.0
_MULTIWAY_LIVE_SEAT_THRESHOLD = 0.4


@dataclass(frozen=True, slots=True)
class _BucketShare:
    cap_ratio: float
    sample_weight: float


@dataclass(frozen=True, slots=True)
class _StratProfileSpec:
    buckets: tuple[_BucketShare, ...]
    bucket_fn: Callable[[torch.Tensor], torch.Tensor]

    @property
    def cap_ratios(self) -> tuple[float, ...]:
        return tuple(b.cap_ratio for b in self.buckets)

    @property
    def sample_weights(self) -> tuple[float, ...]:
        return tuple(b.sample_weight for b in self.buckets)


def nlhe_infoset_bucket(feats: torch.Tensor) -> torch.Tensor:
    streets = feats[:, STREET_OFFSET : STREET_OFFSET + 4].argmax(dim=-1)
    is_preflop_raised = (streets == 0) & (feats[:, SCALAR_OFFSET + 7] > 0.0)
    return torch.where(streets == 0, is_preflop_raised.to(torch.long), streets + 1)


def nlhe_infoset_bucket_v7(feats: torch.Tensor) -> torch.Tensor:
    streets = feats[:, STREET_OFFSET : STREET_OFFSET + 4].argmax(dim=-1)
    raises_norm = feats[:, SCALAR_OFFSET + 7]
    is_bb = feats[:, POSITION_OFFSET + 2] > 0.5
    pf_bucket = torch.where(
        raises_norm <= 0.125,
        torch.zeros_like(streets),
        torch.where(
            raises_norm <= 0.375,
            torch.where(is_bb, torch.full_like(streets, 1), torch.full_like(streets, 2)),
            torch.full_like(streets, 3),
        ),
    )
    return torch.where(streets == 0, pf_bucket, streets + 3)


def nlhe_infoset_bucket_v8(feats: torch.Tensor) -> torch.Tensor:
    base = nlhe_infoset_bucket_v7(feats)
    is_multiway_postflop = (base >= 4) & (
        feats[:, SCALAR_OFFSET + 8] > _MULTIWAY_LIVE_SEAT_THRESHOLD
    )
    return torch.where(is_multiway_postflop, torch.full_like(base, 7), base)


_STRAT_PROFILES: dict[ReservoirStratProfile, _StratProfileSpec] = {
    "v6": _StratProfileSpec(
        (
            _BucketShare(0.14, 0.15),
            _BucketShare(0.22, 0.20),
            _BucketShare(0.23, 0.22),
            _BucketShare(0.21, 0.22),
            _BucketShare(0.20, 0.21),
        ),
        nlhe_infoset_bucket,
    ),
    "v7": _StratProfileSpec(
        tuple(_BucketShare(w, w) for w in (0.12, 0.10, 0.10, 0.08, 0.21, 0.20, 0.19)),
        nlhe_infoset_bucket_v7,
    ),
    "v8": _StratProfileSpec(
        tuple(_BucketShare(w, w) for w in (0.12, 0.10, 0.10, 0.08, 0.19, 0.18, 0.17, 0.06)),
        nlhe_infoset_bucket_v8,
    ),
}


def _split_bucket_capacities(
    total_capacity: int,
    ratios: tuple[float, ...] = _STRAT_PROFILES["v6"].cap_ratios,
) -> tuple[int, ...]:
    num_buckets = len(ratios)
    if total_capacity < num_buckets:
        raise ValueError(
            f"stratified reservoir requires capacity >= {num_buckets}, got {total_capacity}"
        )
    caps = [max(1, round(total_capacity * r)) for r in ratios]
    while sum(caps) > total_capacity:
        largest = max(range(num_buckets), key=lambda i: caps[i])
        caps[largest] -= 1
    while sum(caps) < total_capacity:
        caps[num_buckets // 2] += 1
    return tuple(caps)


def compute_infoset_regret_scale(feats_np: np.ndarray) -> np.ndarray:
    pot_bb = np.maximum(
        np.expm1(feats_np[:, SCALAR_OFFSET + 0].astype(np.float64) * _FEATURE_LOG_SCALE), 1.5
    )
    eff_bb = np.expm1(feats_np[:, SCALAR_OFFSET + 4].astype(np.float64) * _FEATURE_LOG_SCALE)
    scale = pot_bb + 0.5 * np.sqrt(pot_bb * eff_bb)
    if not np.isfinite(scale).all() or bool((scale <= 0.0).any()):
        raise ValueError("Computed non-positive or non-finite infoset regret scale")
    return scale.astype(np.float32)


@dataclass(frozen=True, slots=True)
class _UntrainedStrategy:
    net: NLHEDeepCFRNet


@dataclass(frozen=True, slots=True)
class _TrainedStrategy:
    net: NLHEDeepCFRNet
    iteration: int
    loss: float
    elapsed_sec: float


_StrategyNet = _UntrainedStrategy | _TrainedStrategy


class _DistilledBufferView:
    """Read-only view pairing a StratifiedReservoirBuffer's infosets with distilled SD-CFR targets."""

    def __init__(
        self,
        source: StratifiedReservoirBuffer,
        distilled_targets: tuple[torch.Tensor, ...],
    ) -> None:
        self._source = source
        self._targets = distilled_targets
        self.feature_dim = source.feature_dim
        self.num_actions = source.num_actions
        self.device = source.device

    @property
    def size(self) -> int:
        return self._source.size

    def all_samples_have_legal_action(self) -> bool:
        return self._source.all_samples_have_legal_action()

    @torch.no_grad()
    def sample_into(
        self,
        batch_size: int,
        out_features: torch.Tensor,
        out_mask: torch.Tensor,
        out_targets: torch.Tensor,
        out_weights: torch.Tensor,
    ) -> None:
        alloc = self._source._allocate_counts(batch_size)
        off = 0
        for b_idx, cnt in alloc:
            end = off + cnt
            bucket = self._source.buckets[b_idx]
            idx = torch.randint(0, bucket.size, (cnt,), device=self.device)
            out_features[off:end].copy_(bucket.features.index_select(0, idx))
            out_mask[off:end].copy_(bucket.legal_mask.index_select(0, idx))
            out_targets[off:end].copy_(self._targets[b_idx].index_select(0, idx))
            out_weights[off:end].fill_(1.0)
            off = end

    @torch.no_grad()
    def sample(
        self, batch_size: int
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        out_f = torch.empty((batch_size, self.feature_dim), dtype=torch.float32, device=self.device)
        out_m = torch.empty((batch_size, self.num_actions), dtype=torch.bool, device=self.device)
        out_t = torch.empty((batch_size, self.num_actions), dtype=torch.float32, device=self.device)
        out_w = torch.empty((batch_size,), dtype=torch.float32, device=self.device)
        self.sample_into(batch_size, out_f, out_m, out_t, out_w)
        return out_f, out_m, out_t, out_w


@torch.no_grad()
def _compute_sdcfr_distill_targets(
    strat_buffer: StratifiedReservoirBuffer,
    snapshots: list[tuple[float, dict[str, torch.Tensor]]],
    make_net: Callable[[], NLHEDeepCFRNet],
    device: torch.device,
    use_amp: bool,
    chunk_size: int = 16_384,
) -> tuple[torch.Tensor, ...]:
    amp_bf16 = device.type == "cuda" and use_amp and torch.cuda.is_bf16_supported()
    w_sum = sum(w for w, _ in snapshots)
    accum = tuple(
        torch.zeros((b.size, strat_buffer.num_actions), dtype=torch.float32, device=device)
        for b in strat_buffer.buckets
    )
    eval_net = make_net()
    eval_net.eval()
    for w, sd in snapshots:
        eval_net.load_state_dict(sd)
        for b_idx, bucket in enumerate(strat_buffer.buckets):
            n = bucket.size
            if n == 0:
                continue
            dst = accum[b_idx]
            for start in range(0, n, chunk_size):
                end = min(start + chunk_size, n)
                x = bucket.features[start:end].to(torch.float32)
                m = bucket.legal_mask[start:end]
                if amp_bf16:
                    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                        out = eval_net(x)
                    probs = regret_matching(out.to(torch.float32), m)
                else:
                    probs = regret_matching(eval_net(x), m)
                dst[start:end].add_(probs, alpha=w / w_sum)
    return accum


@dataclass(frozen=True, slots=True)
class _Unexpanded:
    pass


@dataclass(frozen=True, slots=True)
class _OpponentExpansion:
    child_id: int


@dataclass(frozen=True, slots=True)
class _TraverserExpansion:
    features: np.ndarray
    legal_mask: NDArray[np.bool_]
    probs: np.ndarray
    children: list[tuple[AbstractActionId, int]]


_NodeExpansion = _Unexpanded | _OpponentExpansion | _TraverserExpansion
_UNEXPANDED = _Unexpanded()


@dataclass(slots=True)
class _TreeNode:
    hand_idx: int
    traverser: int
    state: NLHEState
    expansion: _NodeExpansion = _UNEXPANDED
    value: float = 0.0


@torch.no_grad()
def _infer_regret_probs(
    adv_net: NLHEDeepCFRNet,
    feats_np: np.ndarray,
    masks_np: np.ndarray,
    device: torch.device,
) -> np.ndarray:
    """Single batched GPU forward pass for regret-matched probabilities."""
    adv_net.eval()
    x = torch.from_numpy(feats_np).to(device=device, dtype=torch.float32, non_blocking=True)
    m = torch.from_numpy(masks_np).to(device=device, dtype=torch.bool, non_blocking=True)
    if device.type == "cuda":
        with torch.amp.autocast("cuda", dtype=torch.bfloat16):
            adv = adv_net(x)
        probs = regret_matching(adv.to(torch.float32), m)
    else:
        adv = adv_net(x)
        probs = regret_matching(adv, m)
    return probs.cpu().numpy()


_Sample = tuple[np.ndarray, NDArray[np.bool_], np.ndarray]


def _stack_samples(samples: list[_Sample]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    if not samples:
        return (
            np.empty((0, NLHE_FEATURE_DIM), dtype=np.float32),
            np.empty((0, NUM_ACTIONS), dtype=np.bool_),
            np.empty((0, NUM_ACTIONS), dtype=np.float32),
        )
    feats, masks, targets = zip(*samples, strict=True)
    return np.stack(feats, axis=0), np.stack(masks, axis=0), np.stack(targets, axis=0)


def _check_regret_probs(probs_np: np.ndarray, masks_np: np.ndarray) -> None:
    if not np.isfinite(probs_np).all() or bool((probs_np < 0.0).any()):
        raise ValueError("Advantage network produced negative or non-finite action probabilities")
    if bool((probs_np[~masks_np] > 0.0).any()):
        raise ValueError("Advantage network assigned probability to an illegal action")
    if not np.allclose(probs_np.sum(axis=1), 1.0, atol=1e-4):
        raise ValueError("Advantage network action probabilities do not sum to 1")


def _append_child(nodes: list[_TreeNode], parent: _TreeNode, state: NLHEState) -> int:
    cid = len(nodes)
    nodes.append(_TreeNode(hand_idx=parent.hand_idx, traverser=parent.traverser, state=state))
    return cid


@dataclass(frozen=True, slots=True)
class _FrontierDecision:
    nid: int
    legal: LegalActionSet
    features: np.ndarray
    legal_mask: NDArray[np.bool_]
    probs: np.ndarray
    sampled_action: AbstractActionId


def _frontier_decisions(
    nodes: list[_TreeNode],
    frontier: list[int],
    adv_net: NLHEDeepCFRNet,
    device: torch.device,
    rng: np.random.Generator,
) -> list[_FrontierDecision]:
    active: list[tuple[int, LegalActionSet]] = []
    states: list[NLHEState] = []
    for nid in frontier:
        node = nodes[nid]
        st = node.state
        if isinstance(st.phase, TerminalPhase):
            node.value = float(st.phase.payoffs[node.traverser]) / float(BIG_BLIND)
            continue
        active.append((nid, st.legal_actions()))
        states.append(st)
    if not active:
        return []

    legals = [legal for _, legal in active]
    feats_np = encode_states_batch(states, legals)
    masks_np = np.asarray([legal.mask() for legal in legals], dtype=np.bool_)
    probs_np = _infer_regret_probs(adv_net, feats_np, masks_np, device)
    _check_regret_probs(probs_np, masks_np)
    sampled_actions = sample_abstract_actions(probs_np, rng)
    return [
        _FrontierDecision(nid, legal, features, mask, probs, sampled)
        for (nid, legal), features, mask, probs, sampled in zip(
            active, feats_np, masks_np, probs_np, sampled_actions, strict=True
        )
    ]


def _expand_every_action(
    nodes: list[_TreeNode], node: _TreeNode, legal: LegalActionSet
) -> list[tuple[AbstractActionId, int]]:
    return [
        (
            act.action_id,
            _append_child(
                nodes, node, apply_abstract_action(node.state, act.action_id, legal, in_place=False)
            ),
        )
        for act in legal.actions
    ]


def _expand_batched_frontier(
    *,
    nodes: list[_TreeNode],
    frontier: list[int],
    hand_node_counts: list[int],
    adv_net: NLHEDeepCFRNet,
    device: torch.device,
    max_nodes_per_hand: int,
    rng: np.random.Generator,
    strat_samples: list[_Sample],
) -> None:
    while decisions := _frontier_decisions(nodes, frontier, adv_net, device, rng):
        next_frontier: list[int] = []
        for decision in decisions:
            node = nodes[decision.nid]
            is_trav = node.state.acting_seat == node.traverser
            if is_trav and hand_node_counts[node.hand_idx] < max_nodes_per_hand:
                children = _expand_every_action(nodes, node, decision.legal)
                hand_node_counts[node.hand_idx] += len(children)
                next_frontier.extend(cid for _, cid in children)
                node.expansion = _TraverserExpansion(
                    features=decision.features,
                    legal_mask=decision.legal_mask,
                    probs=decision.probs,
                    children=children,
                )
                continue
            if not is_trav:
                strat_samples.append((decision.features, decision.legal_mask, decision.probs))
            child_st = apply_abstract_action(
                node.state, decision.sampled_action, decision.legal, in_place=False
            )
            cid = _append_child(nodes, node, child_st)
            node.expansion = _OpponentExpansion(child_id=cid)
            next_frontier.append(cid)
        frontier = next_frontier


def _root_nodes(roots: list[NLHEState], hand_offset: int) -> list[_TreeNode]:
    return [
        _TreeNode(hand_idx=i, traverser=(hand_offset + i) % NUM_SEATS, state=st)
        for i, st in enumerate(roots)
    ]


def _traverser_value_and_regrets(
    nodes: list[_TreeNode], exp: _TraverserExpansion
) -> tuple[float, np.ndarray]:
    action_vals = np.zeros(NUM_ACTIONS, dtype=np.float32)
    node_val = 0.0
    for a, cid in exp.children:
        v_a = nodes[cid].value
        action_vals[a] = v_a
        node_val += float(exp.probs[a]) * v_a
    regrets = np.zeros(NUM_ACTIONS, dtype=np.float32)
    for a, _cid in exp.children:
        regrets[a] = action_vals[a] - node_val
    return node_val, regrets


def _backpropagate_values(nodes: list[_TreeNode], adv_samples: list[_Sample]) -> None:
    for nid in range(len(nodes) - 1, -1, -1):
        node = nodes[nid]
        if isinstance(node.state.phase, TerminalPhase):
            continue
        match node.expansion:
            case _TraverserExpansion() as exp:
                node.value, regrets = _traverser_value_and_regrets(nodes, exp)
                adv_samples.append((exp.features, exp.legal_mask, regrets))
            case _OpponentExpansion(child_id=child_id):
                node.value = nodes[child_id].value
            case _Unexpanded():
                raise RuntimeError(f"non-terminal traversal node {nid} was never expanded")


def run_batched_external_traversals(
    adv_net: NLHEDeepCFRNet,
    *,
    num_traversals: int,
    batch_size: int,
    rng: np.random.Generator,
    device: torch.device,
    stack_mode: StackMode = "variable",
    min_stack_bb: float = 20.0,
    max_stack_bb: float = 200.0,
    max_nodes_per_hand: int = 96,
) -> tuple[
    tuple[np.ndarray, np.ndarray, np.ndarray],
    tuple[np.ndarray, np.ndarray, np.ndarray],
    dict[str, int],
]:
    """Run `num_traversals` 6-max External-Sampling MCCFR traversals using batched GPU inference.

    Returns:
        adv_data:   (feats [Na, F], masks [Na, A], regrets [Na, A])
        strat_data: (feats [Ns, F], masks [Ns, A], probs   [Ns, A])
        counters:   dict of traversal counts (nodes_visited, adv_samples, strat_samples)
    """
    if num_traversals < 0:
        raise ValueError(f"num_traversals must be non-negative, got {num_traversals}")
    if batch_size <= 0:
        raise ValueError(f"batch_size must be positive, got {batch_size}")
    if max_nodes_per_hand <= 0:
        raise ValueError(f"max_nodes_per_hand must be positive, got {max_nodes_per_hand}")
    adv_samples: list[_Sample] = []
    strat_samples: list[_Sample] = []

    total_nodes = 0
    remaining = num_traversals
    hand_offset = 0

    while remaining > 0:
        cur_b = min(batch_size, remaining)
        remaining -= cur_b

        roots = sample_random_hands(
            rng,
            cur_b,
            num_seats=NUM_SEATS,
            stack_mode=stack_mode,
            min_stack_bb=min_stack_bb,
            max_stack_bb=max_stack_bb,
        )

        nodes = _root_nodes(roots, hand_offset)
        hand_offset += cur_b

        _expand_batched_frontier(
            nodes=nodes,
            frontier=list(range(len(nodes))),
            hand_node_counts=[1] * cur_b,
            adv_net=adv_net,
            device=device,
            max_nodes_per_hand=max_nodes_per_hand,
            rng=rng,
            strat_samples=strat_samples,
        )

        total_nodes += len(nodes)

        _backpropagate_values(nodes, adv_samples)

    adv_data = _stack_samples(adv_samples)
    strat_data = _stack_samples(strat_samples)
    return (
        adv_data,
        strat_data,
        {
            "nodes_visited": total_nodes,
            "adv_samples": int(adv_data[0].shape[0]),
            "strat_samples": int(strat_data[0].shape[0]),
        },
    )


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


def _ingest_traversal_samples(
    adv_buffer: ReservoirBuffer | StratifiedReservoirBuffer,
    strat_buffer: ReservoirBuffer | StratifiedReservoirBuffer,
    adv_data: tuple[np.ndarray, np.ndarray, np.ndarray],
    strat_data: tuple[np.ndarray, np.ndarray, np.ndarray],
    adv_w: float,
    strat_w: float,
    *,
    normalize_advantages: bool,
) -> None:
    if adv_data[0].shape[0] > 0:
        adv_regrets = adv_data[2]
        if normalize_advantages:
            scale = compute_infoset_regret_scale(adv_data[0])
            adv_regrets = adv_regrets / scale[:, None]
        adv_buffer.add_batch(
            torch.from_numpy(adv_data[0]),
            torch.from_numpy(adv_data[1]),
            torch.from_numpy(adv_regrets),
            torch.full((adv_data[0].shape[0],), adv_w, dtype=torch.float32),
        )
    if strat_data[0].shape[0] > 0:
        strat_buffer.add_batch(
            torch.from_numpy(strat_data[0]),
            torch.from_numpy(strat_data[1]),
            torch.from_numpy(strat_data[2]),
            torch.full((strat_data[0].shape[0],), strat_w, dtype=torch.float32),
        )


def _sdcfr_snapshot_iters(iterations: int, distill_cfg: DistilledCheckpoints) -> frozenset[int]:
    snapshot_iters = frozenset(
        it
        for it in range(1, iterations + 1)
        if it % distill_cfg.snapshot_every == 0 or it == iterations
    )
    if len(snapshot_iters) < 2:
        raise ValueError(
            f"SD-CFR distillation requires at least 2 snapshots across {iterations} iterations "
            f"(snapshot_every={distill_cfg.snapshot_every} yields {len(snapshot_iters)})"
        )
    return snapshot_iters


def _feature_dtype(dev: torch.device) -> torch.dtype:
    # Store features in float16 on CUDA to maximize reservoir capacity inside 8 GB VRAM
    return torch.float16 if dev.type == "cuda" else torch.float32


def _make_stratified_reservoir(
    cfg: NLHETrainConfig, profile: ReservoirStratProfile, capacity: int, dev: torch.device
) -> StratifiedReservoirBuffer:
    spec = _STRAT_PROFILES[profile]
    return StratifiedReservoirBuffer(
        _split_bucket_capacities(capacity, spec.cap_ratios),
        spec.sample_weights,
        spec.bucket_fn,
        NLHE_FEATURE_DIM,
        NUM_ACTIONS,
        device=dev,
        feature_dtype=_feature_dtype(dev),
        weighted=cfg.weighted_reservoir,
    )


def _make_reservoir(
    cfg: NLHETrainConfig, capacity: int, dev: torch.device
) -> ReservoirBuffer | StratifiedReservoirBuffer:
    if isinstance(cfg.storage, StratifiedReservoir):
        return _make_stratified_reservoir(cfg, cfg.storage.profile, capacity, dev)
    return ReservoirBuffer(
        capacity,
        NLHE_FEATURE_DIM,
        NUM_ACTIONS,
        device=dev,
        feature_dtype=_feature_dtype(dev),
        weighted=cfg.weighted_reservoir,
    )


def _make_net(cfg: NLHETrainConfig, dev: torch.device) -> NLHEDeepCFRNet:
    return NLHEDeepCFRNet(
        feature_dim=NLHE_FEATURE_DIM,
        num_actions=NUM_ACTIONS,
        hidden_dim=cfg.hidden_dim,
        card_embed_dim=cfg.card_embed_dim,
        num_blocks=cfg.num_blocks,
    ).to(dev)


def _train_strategy_net(cfg: NLHETrainConfig, net: NLHEDeepCFRNet, buffer: TrainingBuffer) -> float:
    return train_network(
        net,
        buffer,
        steps=cfg.strat_train_steps,
        batch_size=min(cfg.batch_size, max(64, buffer.size)),
        lr=cfg.lr,
        min_lr_ratio=cfg.min_lr_ratio,
        weight_decay=cfg.weight_decay,
        loss_mode="strategy",
        use_cuda_graph=cfg.use_cuda_graph,
        use_amp=cfg.use_amp,
    )


def _check_warm_start_arch(cfg: NLHETrainConfig, meta: CheckpointMetadata) -> None:
    if (
        meta.hidden_dim != cfg.hidden_dim
        or meta.card_embed_dim != cfg.card_embed_dim
        or meta.num_blocks != cfg.num_blocks
    ):
        raise ValueError(
            f"resume checkpoint arch ({meta.hidden_dim}x{meta.num_blocks}, "
            f"card={meta.card_embed_dim}) does not match config "
            f"({cfg.hidden_dim}x{cfg.num_blocks}, card={cfg.card_embed_dim})"
        )


@dataclass(frozen=True, slots=True)
class _PlainStrategyStore:
    buffer: ReservoirBuffer | StratifiedReservoirBuffer
    checkpoints: StandardCheckpoints | None


@dataclass(frozen=True, slots=True)
class _DistilledStrategyStore:
    buffer: StratifiedReservoirBuffer
    checkpoints: DistilledCheckpoints
    snapshot_iters: frozenset[int]


_StrategyStore = _PlainStrategyStore | _DistilledStrategyStore


def _new_strategy_store(cfg: NLHETrainConfig, dev: torch.device) -> _StrategyStore:
    capacity = cfg.strat_buffer_capacity
    match cfg.storage:
        case StratifiedReservoir(checkpoints=DistilledCheckpoints() as distilled, profile=profile):
            snapshot_iters = _sdcfr_snapshot_iters(cfg.iterations, distilled)
            buffer = _make_stratified_reservoir(cfg, profile, capacity, dev)
            return _DistilledStrategyStore(buffer, distilled, snapshot_iters)
        case (
            UniformReservoir(checkpoints=checkpoints)
            | StratifiedReservoir(checkpoints=(StandardCheckpoints() | None) as checkpoints)
        ):
            return _PlainStrategyStore(_make_reservoir(cfg, capacity, dev), checkpoints)
    raise AssertionError(f"unhandled storage plan {cfg.storage!r}")


@dataclass(slots=True)
class _TrainingRun:
    cfg: NLHETrainConfig
    dev: torch.device
    rng: np.random.Generator
    adv_buffer: ReservoirBuffer | StratifiedReservoirBuffer
    strat_store: _StrategyStore
    adv_net: NLHEDeepCFRNet
    strategy: _StrategyNet
    t_start: float
    prior_elapsed_sec: float = 0.0
    start_iter: int = 0
    total_nodes: int = 0
    total_traversals: int = 0
    iter_logs: list[IterLogDict] = field(default_factory=list)
    adv_snapshots: list[tuple[float, dict[str, torch.Tensor]]] = field(default_factory=list)


def _new_training_run(cfg: NLHETrainConfig) -> _TrainingRun:
    dev = torch.device(cfg.device)
    strat_store = _new_strategy_store(cfg, dev)
    torch.manual_seed(cfg.seed)
    rng = np.random.default_rng(cfg.seed)
    adv_buffer = _make_reservoir(cfg, cfg.adv_buffer_capacity, dev)
    adv_net = _make_net(cfg, dev)
    strat_net = _make_net(cfg, dev)
    return _TrainingRun(
        cfg=cfg,
        dev=dev,
        rng=rng,
        adv_buffer=adv_buffer,
        strat_store=strat_store,
        adv_net=adv_net,
        strategy=_UntrainedStrategy(strat_net),
        t_start=time.perf_counter(),
    )


def _run_traversals_into_buffers(run: _TrainingRun, adv_w: float, strat_w: float) -> dict[str, int]:
    cfg = run.cfg

    def ingest(
        adv_data: tuple[np.ndarray, np.ndarray, np.ndarray],
        strat_data: tuple[np.ndarray, np.ndarray, np.ndarray],
    ) -> None:
        _ingest_traversal_samples(
            run.adv_buffer,
            run.strat_store.buffer,
            adv_data,
            strat_data,
            adv_w,
            strat_w,
            normalize_advantages=cfg.normalize_advantages,
        )

    if isinstance(cfg.traversal, NativeTraversal):
        from deepcfr.native import stream_native_traversals

        iter_seed = int(run.rng.integers(0, 2**63 - 1))
        return stream_native_traversals(
            lambda f_np, m_np: _infer_regret_probs(run.adv_net, f_np, m_np, run.dev),
            ingest,
            num_traversals=cfg.traversals_per_iter,
            batch_size=cfg.traversal_batch_size,
            stack_mode=cfg.stack_mode,
            min_stack_bb=cfg.min_stack_bb,
            max_stack_bb=cfg.max_stack_bb,
            max_nodes_per_hand=cfg.max_nodes_per_hand,
            chance_branches=cfg.traversal.chance_branches,
            turn_chance_branches=cfg.traversal.turn_chance_branches,
            open_limp_pct=cfg.traversal.open_limp_pct,
            sizing_jitter_pct=cfg.traversal.sizing_jitter_pct,
            seed=iter_seed,
        )
    adv_data, strat_data, counts = run_batched_external_traversals(
        run.adv_net,
        num_traversals=cfg.traversals_per_iter,
        batch_size=cfg.traversal_batch_size,
        rng=run.rng,
        device=run.dev,
        stack_mode=cfg.stack_mode,
        min_stack_bb=cfg.min_stack_bb,
        max_stack_bb=cfg.max_stack_bb,
        max_nodes_per_hand=cfg.max_nodes_per_hand,
    )
    ingest(adv_data, strat_data)
    return counts


def _add_traversal_counts(run: _TrainingRun, counts: dict[str, int]) -> None:
    run.total_nodes += counts["nodes_visited"]
    run.total_traversals += run.cfg.traversals_per_iter


def _persist_state(run: _TrainingRun, completed_iter: int) -> None:
    checkpoints = run.strat_store.checkpoints
    if checkpoints is None:
        return
    strategy = run.strategy
    snap = RestoredTrainingState(
        completed_iter,
        run.total_nodes,
        run.total_traversals,
        run.prior_elapsed_sec + (time.perf_counter() - run.t_start),
        run.iter_logs,
        run.adv_snapshots,
        SavedStrategyRecord(strategy.iteration, strategy.loss, strategy.net.state_dict())
        if isinstance(strategy, _TrainedStrategy)
        else None,
    )
    save_training_state(
        Path(checkpoints.out_dir) / TRAIN_STATE_FILENAME,
        run.cfg,
        run.adv_net,
        run.adv_buffer,
        run.strat_store.buffer,
        snap,
        run.rng,
        run.dev,
    )


def _restore_exact_state(run: _TrainingRun, resume: ExactStateResume) -> None:
    restored = load_training_state(
        resume.path, run.cfg, run.adv_net, run.adv_buffer, run.strat_store.buffer, run.rng, run.dev
    )
    run.start_iter = restored.iteration
    run.total_nodes = restored.total_nodes
    run.total_traversals = restored.total_traversals
    run.prior_elapsed_sec = restored.prior_elapsed_sec
    run.iter_logs = restored.iter_logs
    run.adv_snapshots = restored.adv_snapshots
    if restored.last_strat is not None:
        run.strategy.net.load_state_dict(restored.last_strat.state_dict)
        run.strategy = _TrainedStrategy(
            run.strategy.net, restored.last_strat.iteration, restored.last_strat.loss, 0.0
        )


def _warm_start(run: _TrainingRun, resume: WarmStartCheckpoint) -> None:
    resume_adv, resume_meta = load_policy(resume.path, device=run.dev, mode="advantage")
    resume_strat, _ = load_policy(resume.path, device=run.dev, mode="strategy")
    _check_warm_start_arch(run.cfg, resume_meta)
    run.adv_net.load_state_dict(resume_adv.model.state_dict())
    run.strategy.net.load_state_dict(resume_strat.model.state_dict())
    del resume_adv, resume_strat
    for _wp in range(resume.warm_passes):
        _add_traversal_counts(run, _run_traversals_into_buffers(run, 1.0, 1.0))


def _is_due(it: int, every: int, iterations: int) -> bool:
    return it % every == 0 or it == iterations


def _train_advantage_net(run: _TrainingRun, it: int) -> float:
    cfg = run.cfg
    if not cfg.warm_start_adv:
        run.adv_net = _make_net(cfg, run.dev)
        adv_lr = cfg.lr
    else:
        adv_lr = cfg.lr if it == 1 else cfg.lr * cfg.warm_start_lr_scale
    return train_network(
        run.adv_net,
        run.adv_buffer,
        steps=cfg.adv_train_steps,
        batch_size=min(cfg.batch_size, max(64, run.adv_buffer.size)),
        lr=adv_lr,
        min_lr_ratio=cfg.min_lr_ratio,
        weight_decay=cfg.weight_decay,
        loss_mode="advantage",
        use_cuda_graph=cfg.use_cuda_graph,
        use_amp=cfg.use_amp,
    )


def _record_adv_snapshot(run: _TrainingRun, weight: float, max_snapshots: int) -> None:
    cpu_sd = {k: v.detach().cpu().clone() for k, v in run.adv_net.state_dict().items()}
    run.adv_snapshots.append((weight, cpu_sd))
    if len(run.adv_snapshots) > max_snapshots:
        run.adv_snapshots.pop(0)


def _run_iteration(
    run: _TrainingRun, it: int, distilled: _DistilledStrategyStore | None
) -> BaseIterLogDict:
    cfg = run.cfg
    strat_w = float(it) ** cfg.strat_weight_power
    t0 = time.perf_counter()
    counts = _run_traversals_into_buffers(run, float(it) ** cfg.adv_weight_power, strat_w)
    t_trav = time.perf_counter() - t0
    _add_traversal_counts(run, counts)

    t1 = time.perf_counter()
    adv_loss = _train_advantage_net(run, it)
    t_train = time.perf_counter() - t1

    if distilled is not None and it in distilled.snapshot_iters:
        _record_adv_snapshot(run, strat_w, distilled.checkpoints.max_snapshots)

    base_log: BaseIterLogDict = {
        "iter": it,
        "trav_sec": t_trav,
        "train_sec": t_train,
        "nodes": counts["nodes_visited"],
        "nodes_per_sec": counts["nodes_visited"] / max(t_trav, 1e-6),
        "adv_buf": run.adv_buffer.size,
        "strat_buf": run.strat_store.buffer.size,
        "adv_loss": adv_loss,
    }
    run.iter_logs.append(base_log)
    return base_log


def _save_sdcfr_checkpoint(
    run: _TrainingRun, store: _DistilledStrategyStore, it: int, strat_log: StratIterLogDict
) -> None:
    if len(run.adv_snapshots) < 2:
        return
    cfg = run.cfg
    distill_targets = _compute_sdcfr_distill_targets(
        store.buffer,
        run.adv_snapshots,
        functools.partial(_make_net, cfg, run.dev),
        run.dev,
        cfg.use_amp,
    )
    distill_view = _DistilledBufferView(store.buffer, distill_targets)
    sdcfr_net = _make_net(cfg, run.dev)
    sdcfr_loss = _train_strategy_net(cfg, sdcfr_net, distill_view)
    distill_log: DistilledIterLogDict = {**strat_log, "sdcfr_loss": sdcfr_loss}
    run.iter_logs[-1] = distill_log
    save_checkpoint(
        Path(store.checkpoints.out_dir) / f"ckpt_iter_{it:04d}_sdcfr.pt",
        strategy_net=sdcfr_net,
        advantage_net=run.adv_net,
        config=cfg,
        iteration=it,
        metrics={"last_log": distill_log},
    )


def _save_strategy_checkpoints(
    run: _TrainingRun,
    checkpoints: StandardCheckpoints | DistilledCheckpoints,
    it: int,
    base_log: BaseIterLogDict,
) -> StratIterLogDict:
    cfg = run.cfg
    t_ck = time.perf_counter()
    strat_net = _make_net(cfg, run.dev)
    strat_loss = _train_strategy_net(cfg, strat_net, run.strat_store.buffer)
    run.strategy = _TrainedStrategy(
        net=strat_net,
        iteration=it,
        loss=strat_loss,
        elapsed_sec=time.perf_counter() - t_ck,
    )
    strat_log: StratIterLogDict = {**base_log, "strat_loss": strat_loss}
    run.iter_logs[-1] = strat_log
    ckpt_dir = Path(checkpoints.out_dir)
    for path in (ckpt_dir / f"ckpt_iter_{it:04d}.pt", ckpt_dir / "latest.pt"):
        save_checkpoint(
            path,
            strategy_net=strat_net,
            advantage_net=run.adv_net,
            config=cfg,
            iteration=it,
            metrics={"last_log": strat_log},
        )
    return strat_log


def _state_save_due(run: _TrainingRun, it: int) -> bool:
    checkpoints = run.strat_store.checkpoints
    return (
        checkpoints is not None
        and checkpoints.save_state_every > 0
        and _is_due(it, checkpoints.save_state_every, run.cfg.iterations)
    )


@dataclass(frozen=True, slots=True)
class _LoopEnd:
    completed_iter: int
    stopped_early: bool


def _never_stop() -> bool:
    return False


def _ignore_log(_log: IterLogDict) -> None:
    pass


def _stop_before_iteration(run: _TrainingRun, completed_iter: int) -> _LoopEnd:
    if completed_iter > run.start_iter:
        _persist_state(run, completed_iter)
    return _LoopEnd(completed_iter, stopped_early=True)


def _train_iterations(
    run: _TrainingRun,
    on_iter: Callable[[IterLogDict], None],
    should_stop: Callable[[], bool],
) -> _LoopEnd:
    cfg = run.cfg
    store = run.strat_store
    distilled = store if isinstance(store, _DistilledStrategyStore) else None
    completed_iter = run.start_iter
    for it in range(run.start_iter + 1, cfg.iterations + 1):
        if should_stop():
            return _stop_before_iteration(run, completed_iter)

        base_log = _run_iteration(run, it, distilled)
        completed_iter = it
        on_iter(base_log)
        if store.checkpoints is not None and _is_due(
            it, store.checkpoints.save_every, cfg.iterations
        ):
            strat_log = _save_strategy_checkpoints(run, store.checkpoints, it, base_log)
            if distilled is not None:
                _save_sdcfr_checkpoint(run, distilled, it, strat_log)
        stop_now = should_stop()
        if stop_now or _state_save_due(run, it):
            _persist_state(run, it)
        if stop_now and it < cfg.iterations:
            return _LoopEnd(completed_iter, stopped_early=True)
    return _LoopEnd(completed_iter, stopped_early=False)


def _stopped_result(
    run: _TrainingRun, completed_iter: int
) -> tuple[DeepCFRPolicy | None, StoppedTrainSummaryDict]:
    strategy = run.strategy
    trained = strategy if isinstance(strategy, _TrainedStrategy) else None
    summary: StoppedTrainSummaryDict = {
        "completed_iteration": completed_iter,
        "target_iterations": run.cfg.iterations,
        "stopped_early": True,
        "total_sec": run.prior_elapsed_sec + (time.perf_counter() - run.t_start),
        "strat_train_sec": 0.0,
        "final_strat_loss": None if trained is None else trained.loss,
        "total_traversals": run.total_traversals,
        "total_nodes": run.total_nodes,
        "adv_buf_size": run.adv_buffer.size,
        "strat_buf_size": run.strat_store.buffer.size,
        "iter_logs": run.iter_logs,
    }
    policy = (
        None if trained is None else DeepCFRPolicy(trained.net, mode="strategy", device=run.dev)
    )
    return policy, summary


def _final_strategy(run: _TrainingRun) -> _TrainedStrategy:
    strategy = run.strategy
    if isinstance(strategy, _TrainedStrategy) and strategy.iteration == run.cfg.iterations:
        return strategy
    t_s0 = time.perf_counter()
    net = _make_net(run.cfg, run.dev)
    loss = _train_strategy_net(run.cfg, net, run.strat_store.buffer)
    return _TrainedStrategy(net, run.cfg.iterations, loss, time.perf_counter() - t_s0)


def _completed_result(
    run: _TrainingRun, completed_iter: int
) -> tuple[DeepCFRPolicy, CompletedTrainSummaryDict]:
    final = _final_strategy(run)
    summary: CompletedTrainSummaryDict = {
        "completed_iteration": completed_iter,
        "target_iterations": run.cfg.iterations,
        "stopped_early": False,
        "total_sec": run.prior_elapsed_sec + (time.perf_counter() - run.t_start),
        "strat_train_sec": final.elapsed_sec,
        "final_strat_loss": final.loss,
        "total_traversals": run.total_traversals,
        "total_nodes": run.total_nodes,
        "adv_buf_size": run.adv_buffer.size,
        "strat_buf_size": run.strat_store.buffer.size,
        "iter_logs": run.iter_logs,
    }
    return DeepCFRPolicy(final.net, mode="strategy", device=run.dev), summary


def train_deep_cfr_nlhe(
    cfg: NLHETrainConfig,
    *,
    on_iter: Callable[[IterLogDict], None] | None = None,
    should_stop: Callable[[], bool] | None = None,
) -> tuple[DeepCFRPolicy | None, TrainSummaryDict]:
    """Train a 6-max variable-stack NLHE Deep CFR bot on GPU."""
    run = _new_training_run(cfg)
    if isinstance(cfg.resume, ExactStateResume):
        _restore_exact_state(run, cfg.resume)
    elif isinstance(cfg.resume, WarmStartCheckpoint):
        _warm_start(run, cfg.resume)

    end = _train_iterations(
        run,
        _ignore_log if on_iter is None else on_iter,
        _never_stop if should_stop is None else should_stop,
    )
    if end.stopped_early:
        return _stopped_result(run, end.completed_iter)
    return _completed_result(run, end.completed_iter)
