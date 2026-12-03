"""Batched GPU Deep CFR trainer for 6-max variable-stack NLHE."""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal, TypedDict

import numpy as np
import torch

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
from deepcfr.reservoir import ReservoirBuffer, StratifiedReservoirBuffer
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
class _TrainedStrategy:
    iteration: int
    loss: float
    elapsed_sec: float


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
    legal_mask: list[bool]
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


def _expand_batched_frontier(  # noqa: C901
    *,
    nodes: list[_TreeNode],
    frontier: list[int],
    hand_node_counts: list[int],
    adv_net: NLHEDeepCFRNet,
    device: torch.device,
    max_nodes_per_hand: int,
    rng: np.random.Generator,
    strat_feats_list: list[np.ndarray],
    strat_masks_list: list[np.ndarray],
    strat_targs_list: list[np.ndarray],
) -> None:
    while frontier:
        active_ids: list[int] = []
        active_states: list[NLHEState] = []
        active_legals: list[LegalActionSet] = []
        active_masks: list[list[bool]] = []

        for nid in frontier:
            node = nodes[nid]
            st = node.state
            if isinstance(st.phase, TerminalPhase):
                node.value = float(st.phase.payoffs[node.traverser]) / float(BIG_BLIND)
                continue
            legal = st.legal_actions()
            active_ids.append(nid)
            active_states.append(st)
            active_legals.append(legal)
            active_masks.append(legal.mask())

        if not active_ids:
            break

        feats_np = encode_states_batch(active_states, active_legals)
        masks_np = np.asarray(active_masks, dtype=np.bool_)
        probs_np = _infer_regret_probs(adv_net, feats_np, masks_np, device)
        if not np.isfinite(probs_np).all() or bool((probs_np < 0.0).any()):
            raise ValueError(
                "Advantage network produced negative or non-finite action probabilities"
            )
        if bool((probs_np[~masks_np] > 0.0).any()):
            raise ValueError("Advantage network assigned probability to an illegal action")
        if not np.allclose(probs_np.sum(axis=1), 1.0, atol=1e-4):
            raise ValueError("Advantage network action probabilities do not sum to 1")

        sampled_actions = sample_abstract_actions(probs_np, rng)
        next_frontier: list[int] = []

        for k, nid in enumerate(active_ids):
            node = nodes[nid]
            st = node.state
            legal = active_legals[k]
            mask = active_masks[k]
            p_row = probs_np[k]

            h_idx = node.hand_idx
            is_trav = st.acting_seat == node.traverser
            if is_trav and hand_node_counts[h_idx] < max_nodes_per_hand:
                children: list[tuple[AbstractActionId, int]] = []
                for act in legal.actions:
                    child_st = apply_abstract_action(st, act.action_id, legal, in_place=False)
                    cid = len(nodes)
                    nodes.append(
                        _TreeNode(
                            hand_idx=h_idx,
                            traverser=node.traverser,
                            state=child_st,
                        )
                    )
                    children.append((act.action_id, cid))
                    next_frontier.append(cid)
                    hand_node_counts[h_idx] += 1
                node.expansion = _TraverserExpansion(
                    features=feats_np[k],
                    legal_mask=mask,
                    probs=p_row,
                    children=children,
                )
            else:
                if not is_trav:
                    strat_feats_list.append(feats_np[k])
                    strat_masks_list.append(masks_np[k])
                    strat_targs_list.append(p_row)

                chosen = sampled_actions[k]

                child_st = apply_abstract_action(st, chosen, legal, in_place=False)
                cid = len(nodes)
                nodes.append(
                    _TreeNode(
                        hand_idx=h_idx,
                        traverser=node.traverser,
                        state=child_st,
                    )
                )
                node.expansion = _OpponentExpansion(child_id=cid)
                next_frontier.append(cid)

        frontier = next_frontier


def run_batched_external_traversals(  # noqa: C901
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
    adv_feats_list: list[np.ndarray] = []
    adv_masks_list: list[np.ndarray] = []
    adv_targs_list: list[np.ndarray] = []

    strat_feats_list: list[np.ndarray] = []
    strat_masks_list: list[np.ndarray] = []
    strat_targs_list: list[np.ndarray] = []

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

        nodes: list[_TreeNode] = []
        hand_node_counts = [1] * cur_b
        frontier: list[int] = []

        for i, st in enumerate(roots):
            trav = (hand_offset + i) % NUM_SEATS
            nid = len(nodes)
            nodes.append(
                _TreeNode(
                    hand_idx=i,
                    traverser=trav,
                    state=st,
                )
            )
            frontier.append(nid)
        hand_offset += cur_b

        _expand_batched_frontier(
            nodes=nodes,
            frontier=frontier,
            hand_node_counts=hand_node_counts,
            adv_net=adv_net,
            device=device,
            max_nodes_per_hand=max_nodes_per_hand,
            rng=rng,
            strat_feats_list=strat_feats_list,
            strat_masks_list=strat_masks_list,
            strat_targs_list=strat_targs_list,
        )

        total_nodes += len(nodes)

        for nid in range(len(nodes) - 1, -1, -1):
            node = nodes[nid]
            if isinstance(node.state.phase, TerminalPhase):
                continue
            exp = node.expansion
            if isinstance(exp, _TraverserExpansion):
                action_vals = np.zeros(NUM_ACTIONS, dtype=np.float32)
                node_val = 0.0
                for a, cid in exp.children:
                    v_a = nodes[cid].value
                    action_vals[a] = v_a
                    node_val += float(exp.probs[a]) * v_a
                node.value = node_val

                regrets = np.zeros(NUM_ACTIONS, dtype=np.float32)
                for a, _cid in exp.children:
                    regrets[a] = action_vals[a] - node_val
                adv_feats_list.append(exp.features)
                adv_masks_list.append(np.asarray(exp.legal_mask, dtype=np.bool_))
                adv_targs_list.append(regrets)
            elif isinstance(exp, _OpponentExpansion):
                node.value = nodes[exp.child_id].value
            else:
                raise RuntimeError(f"non-terminal traversal node {nid} was never expanded")

    def _stack_or_empty(
        f_list: list[np.ndarray], m_list: list[np.ndarray], t_list: list[np.ndarray]
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        if not f_list:
            return (
                np.empty((0, NLHE_FEATURE_DIM), dtype=np.float32),
                np.empty((0, NUM_ACTIONS), dtype=np.bool_),
                np.empty((0, NUM_ACTIONS), dtype=np.float32),
            )
        return np.stack(f_list, axis=0), np.stack(m_list, axis=0), np.stack(t_list, axis=0)

    adv_data = _stack_or_empty(adv_feats_list, adv_masks_list, adv_targs_list)
    strat_data = _stack_or_empty(strat_feats_list, strat_masks_list, strat_targs_list)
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


def train_deep_cfr_nlhe(  # noqa: C901
    cfg: NLHETrainConfig,
    *,
    on_iter: Callable[[IterLogDict], None] | None = None,
    should_stop: Callable[[], bool] | None = None,
) -> tuple[DeepCFRPolicy | None, TrainSummaryDict]:
    """Train a 6-max variable-stack NLHE Deep CFR bot on GPU."""
    checkpoints = cfg.storage.checkpoints
    distill_cfg = checkpoints if isinstance(checkpoints, DistilledCheckpoints) else None
    sdcfr_snapshot_iters: frozenset[int] = frozenset()
    if distill_cfg is not None:
        sdcfr_snapshot_iters = frozenset(
            it
            for it in range(1, cfg.iterations + 1)
            if it % distill_cfg.snapshot_every == 0 or it == cfg.iterations
        )
        if len(sdcfr_snapshot_iters) < 2:
            raise ValueError(
                f"SD-CFR distillation requires at least 2 snapshots across {cfg.iterations} iterations "
                f"(snapshot_every={distill_cfg.snapshot_every} yields {len(sdcfr_snapshot_iters)})"
            )
    torch.manual_seed(cfg.seed)
    rng = np.random.default_rng(cfg.seed)
    dev = torch.device(cfg.device)

    # Store features in float16 on CUDA to maximize reservoir capacity inside 8 GB VRAM
    feat_dtype = torch.float16 if dev.type == "cuda" else torch.float32

    def make_buffer(capacity: int) -> ReservoirBuffer | StratifiedReservoirBuffer:
        if isinstance(cfg.storage, StratifiedReservoir):
            spec = _STRAT_PROFILES[cfg.storage.profile]
            return StratifiedReservoirBuffer(
                _split_bucket_capacities(capacity, spec.cap_ratios),
                spec.sample_weights,
                spec.bucket_fn,
                NLHE_FEATURE_DIM,
                NUM_ACTIONS,
                device=dev,
                feature_dtype=feat_dtype,
                weighted=cfg.weighted_reservoir,
            )
        return ReservoirBuffer(
            capacity,
            NLHE_FEATURE_DIM,
            NUM_ACTIONS,
            device=dev,
            feature_dtype=feat_dtype,
            weighted=cfg.weighted_reservoir,
        )

    adv_buffer = make_buffer(cfg.adv_buffer_capacity)
    strat_buffer = make_buffer(cfg.strat_buffer_capacity)

    def make_net() -> NLHEDeepCFRNet:
        return NLHEDeepCFRNet(
            feature_dim=NLHE_FEATURE_DIM,
            num_actions=NUM_ACTIONS,
            hidden_dim=cfg.hidden_dim,
            card_embed_dim=cfg.card_embed_dim,
            num_blocks=cfg.num_blocks,
        ).to(dev)

    adv_net = make_net()
    strat_net = make_net()

    t_start = time.perf_counter()
    prior_elapsed_sec = 0.0
    start_iter = 0
    total_nodes = 0
    total_traversals = 0
    iter_logs: list[IterLogDict] = []
    last_strat: _TrainedStrategy | None = None
    adv_snapshots: list[tuple[float, dict[str, torch.Tensor]]] = []
    stopped_early = False

    def run_traversals_into_buffers(adv_w: float, strat_w: float) -> dict[str, int]:
        def ingest(
            adv_data: tuple[np.ndarray, np.ndarray, np.ndarray],
            strat_data: tuple[np.ndarray, np.ndarray, np.ndarray],
        ) -> None:
            _ingest_traversal_samples(
                adv_buffer,
                strat_buffer,
                adv_data,
                strat_data,
                adv_w,
                strat_w,
                normalize_advantages=cfg.normalize_advantages,
            )

        if isinstance(cfg.traversal, NativeTraversal):
            from deepcfr.native import stream_native_traversals

            iter_seed = int(rng.integers(0, 2**63 - 1))
            return stream_native_traversals(
                lambda f_np, m_np: _infer_regret_probs(adv_net, f_np, m_np, dev),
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
            adv_net,
            num_traversals=cfg.traversals_per_iter,
            batch_size=cfg.traversal_batch_size,
            rng=rng,
            device=dev,
            stack_mode=cfg.stack_mode,
            min_stack_bb=cfg.min_stack_bb,
            max_stack_bb=cfg.max_stack_bb,
            max_nodes_per_hand=cfg.max_nodes_per_hand,
        )
        ingest(adv_data, strat_data)
        return counts

    def persist_state(completed_iter: int) -> None:
        if checkpoints is None:
            return
        snap = RestoredTrainingState(
            completed_iter,
            total_nodes,
            total_traversals,
            prior_elapsed_sec + (time.perf_counter() - t_start),
            iter_logs,
            adv_snapshots,
            SavedStrategyRecord(last_strat.iteration, last_strat.loss, strat_net.state_dict())
            if last_strat is not None
            else None,
        )
        save_training_state(
            Path(checkpoints.out_dir) / TRAIN_STATE_FILENAME,
            cfg,
            adv_net,
            adv_buffer,
            strat_buffer,
            snap,
            rng,
            dev,
        )

    if isinstance(cfg.resume, ExactStateResume):
        restored = load_training_state(
            cfg.resume.path, cfg, adv_net, adv_buffer, strat_buffer, rng, dev
        )
        start_iter, total_nodes, total_traversals = (
            restored.iteration,
            restored.total_nodes,
            restored.total_traversals,
        )
        prior_elapsed_sec, iter_logs, adv_snapshots = (
            restored.prior_elapsed_sec,
            restored.iter_logs,
            restored.adv_snapshots,
        )
        if restored.last_strat is not None:
            strat_net.load_state_dict(restored.last_strat.state_dict)
            last_strat = _TrainedStrategy(
                restored.last_strat.iteration, restored.last_strat.loss, 0.0
            )
    elif isinstance(cfg.resume, WarmStartCheckpoint):
        resume_adv, resume_meta = load_policy(cfg.resume.path, device=dev, mode="advantage")
        resume_strat, _ = load_policy(cfg.resume.path, device=dev, mode="strategy")
        if (
            resume_meta.hidden_dim != cfg.hidden_dim
            or resume_meta.card_embed_dim != cfg.card_embed_dim
            or resume_meta.num_blocks != cfg.num_blocks
        ):
            raise ValueError(
                f"resume checkpoint arch ({resume_meta.hidden_dim}x{resume_meta.num_blocks}, "
                f"card={resume_meta.card_embed_dim}) does not match config "
                f"({cfg.hidden_dim}x{cfg.num_blocks}, card={cfg.card_embed_dim})"
            )
        adv_net.load_state_dict(resume_adv.model.state_dict())
        strat_net.load_state_dict(resume_strat.model.state_dict())
        del resume_adv, resume_strat

        for _wp in range(cfg.resume.warm_passes):
            counts = run_traversals_into_buffers(1.0, 1.0)
            total_nodes += counts["nodes_visited"]
            total_traversals += cfg.traversals_per_iter

    completed_iter = start_iter
    for it in range(start_iter + 1, cfg.iterations + 1):
        if should_stop is not None and should_stop():
            stopped_early = True
            if completed_iter > start_iter:
                persist_state(completed_iter)
            break

        adv_w = float(it) ** cfg.adv_weight_power
        strat_w = float(it) ** cfg.strat_weight_power
        t0 = time.perf_counter()
        counts = run_traversals_into_buffers(adv_w, strat_w)
        t_trav = time.perf_counter() - t0
        total_nodes += counts["nodes_visited"]
        total_traversals += cfg.traversals_per_iter

        t1 = time.perf_counter()
        if not cfg.warm_start_adv:
            adv_net = make_net()
            adv_lr = cfg.lr
        else:
            adv_lr = cfg.lr if it == 1 else cfg.lr * cfg.warm_start_lr_scale
        adv_loss = train_network(
            adv_net,
            adv_buffer,
            steps=cfg.adv_train_steps,
            batch_size=min(cfg.batch_size, max(64, adv_buffer.size)),
            lr=adv_lr,
            min_lr_ratio=cfg.min_lr_ratio,
            weight_decay=cfg.weight_decay,
            loss_mode="advantage",
            use_cuda_graph=cfg.use_cuda_graph,
            use_amp=cfg.use_amp,
        )
        t_train = time.perf_counter() - t1

        if distill_cfg is not None and it in sdcfr_snapshot_iters:
            cpu_sd = {k: v.detach().cpu().clone() for k, v in adv_net.state_dict().items()}
            adv_snapshots.append((strat_w, cpu_sd))
            if len(adv_snapshots) > distill_cfg.max_snapshots:
                adv_snapshots.pop(0)

        base_log: BaseIterLogDict = {
            "iter": it,
            "trav_sec": t_trav,
            "train_sec": t_train,
            "nodes": counts["nodes_visited"],
            "nodes_per_sec": counts["nodes_visited"] / max(t_trav, 1e-6),
            "adv_buf": adv_buffer.size,
            "strat_buf": strat_buffer.size,
            "adv_loss": adv_loss,
        }
        iter_logs.append(base_log)
        completed_iter = it

        if on_iter is not None:
            on_iter(base_log)

        if checkpoints is not None and (it % checkpoints.save_every == 0 or it == cfg.iterations):
            t_ck = time.perf_counter()
            strat_net = make_net()
            strat_loss = train_network(
                strat_net,
                strat_buffer,
                steps=cfg.strat_train_steps,
                batch_size=min(cfg.batch_size, max(64, strat_buffer.size)),
                lr=cfg.lr,
                min_lr_ratio=cfg.min_lr_ratio,
                weight_decay=cfg.weight_decay,
                loss_mode="strategy",
                use_cuda_graph=cfg.use_cuda_graph,
                use_amp=cfg.use_amp,
            )
            last_strat = _TrainedStrategy(
                iteration=it,
                loss=strat_loss,
                elapsed_sec=time.perf_counter() - t_ck,
            )
            strat_log: StratIterLogDict = {**base_log, "strat_loss": strat_loss}
            iter_logs[-1] = strat_log
            ckpt_dir = Path(checkpoints.out_dir)
            save_checkpoint(
                ckpt_dir / f"ckpt_iter_{it:04d}.pt",
                strategy_net=strat_net,
                advantage_net=adv_net,
                config=cfg,
                iteration=it,
                metrics={"last_log": strat_log},
            )
            save_checkpoint(
                ckpt_dir / "latest.pt",
                strategy_net=strat_net,
                advantage_net=adv_net,
                config=cfg,
                iteration=it,
                metrics={"last_log": strat_log},
            )
            if distill_cfg is not None and len(adv_snapshots) >= 2:
                if not isinstance(strat_buffer, StratifiedReservoirBuffer):
                    raise TypeError("SD-CFR distillation requires a StratifiedReservoirBuffer")
                distill_targets = _compute_sdcfr_distill_targets(
                    strat_buffer, adv_snapshots, make_net, dev, cfg.use_amp
                )
                distill_view = _DistilledBufferView(strat_buffer, distill_targets)
                sdcfr_net = make_net()
                sdcfr_loss = train_network(
                    sdcfr_net,
                    distill_view,
                    steps=cfg.strat_train_steps,
                    batch_size=min(cfg.batch_size, max(64, distill_view.size)),
                    lr=cfg.lr,
                    min_lr_ratio=cfg.min_lr_ratio,
                    weight_decay=cfg.weight_decay,
                    loss_mode="strategy",
                    use_cuda_graph=cfg.use_cuda_graph,
                    use_amp=cfg.use_amp,
                )
                distill_log: DistilledIterLogDict = {**strat_log, "sdcfr_loss": sdcfr_loss}
                iter_logs[-1] = distill_log
                save_checkpoint(
                    ckpt_dir / f"ckpt_iter_{it:04d}_sdcfr.pt",
                    strategy_net=sdcfr_net,
                    advantage_net=adv_net,
                    config=cfg,
                    iteration=it,
                    metrics={"last_log": distill_log},
                )
                del distill_targets, distill_view, sdcfr_net

        stop_now = should_stop is not None and should_stop()
        save_state_due = (
            checkpoints is not None
            and checkpoints.save_state_every > 0
            and (it % checkpoints.save_state_every == 0 or it == cfg.iterations)
        )
        if checkpoints is not None and (stop_now or save_state_due):
            persist_state(it)
        if stop_now and it < cfg.iterations:
            stopped_early = True
            break

    if stopped_early:
        stopped_summary: StoppedTrainSummaryDict = {
            "completed_iteration": completed_iter,
            "target_iterations": cfg.iterations,
            "stopped_early": True,
            "total_sec": prior_elapsed_sec + (time.perf_counter() - t_start),
            "strat_train_sec": 0.0,
            "final_strat_loss": last_strat.loss if last_strat is not None else None,
            "total_traversals": total_traversals,
            "total_nodes": total_nodes,
            "adv_buf_size": adv_buffer.size,
            "strat_buf_size": strat_buffer.size,
            "iter_logs": iter_logs,
        }
        policy = (
            None if last_strat is None else DeepCFRPolicy(strat_net, mode="strategy", device=dev)
        )
        return policy, stopped_summary

    if last_strat is not None and last_strat.iteration == cfg.iterations:
        final_strat_loss = last_strat.loss
        t_strat = last_strat.elapsed_sec
    else:
        t_s0 = time.perf_counter()
        strat_net = make_net()
        final_strat_loss = train_network(
            strat_net,
            strat_buffer,
            steps=cfg.strat_train_steps,
            batch_size=min(cfg.batch_size, max(64, strat_buffer.size)),
            lr=cfg.lr,
            min_lr_ratio=cfg.min_lr_ratio,
            weight_decay=cfg.weight_decay,
            loss_mode="strategy",
            use_cuda_graph=cfg.use_cuda_graph,
            use_amp=cfg.use_amp,
        )
        t_strat = time.perf_counter() - t_s0

    completed_summary: CompletedTrainSummaryDict = {
        "completed_iteration": completed_iter,
        "target_iterations": cfg.iterations,
        "stopped_early": False,
        "total_sec": prior_elapsed_sec + (time.perf_counter() - t_start),
        "strat_train_sec": t_strat,
        "final_strat_loss": final_strat_loss,
        "total_traversals": total_traversals,
        "total_nodes": total_nodes,
        "adv_buf_size": adv_buffer.size,
        "strat_buf_size": strat_buffer.size,
        "iter_logs": iter_logs,
    }
    return DeepCFRPolicy(strat_net, mode="strategy", device=dev), completed_summary
