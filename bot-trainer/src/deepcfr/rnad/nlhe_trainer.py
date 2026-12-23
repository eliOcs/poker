"""Multi-player (2-6 seat) variable-stack NLHE RNaD trainer over ActionSequenceTransformer."""

from __future__ import annotations

import copy
import pickle
from dataclasses import dataclass
from functools import partial
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from deepcfr.evaluator import sample_abstract_actions
from deepcfr.features import HandBoardCache
from deepcfr.games.abstraction import AbstractActionId
from deepcfr.games.nlhe6max import apply_abstract_action, deal_hand, sample_random_hands
from deepcfr.games.nlhe6max_state import NUM_SEATS, NLHEState, StackMode
from deepcfr.native.rnad_rollout import NativeRNaDBatch, run_native_rnad_rollout
from deepcfr.train_state import atomic_torch_save

from .engine import masked_log_softmax, neurd_policy_loss, vtrace_regularized_returns_batch
from .transformer import (
    ActionSequenceTransformer,
    EncodedSequence,
    collate_sequences,
    encode_action_sequences_batch,
)


@dataclass(frozen=True, slots=True)
class NLHERNaDConfig:
    rounds: int = 20
    hands_per_round: int = 64
    min_players: int = 2
    max_players: int = 6
    d_model: int = 128
    eta: float = 0.20
    lr: float = 3e-4
    anchor_every: int = 5
    seed: int = 42
    device: str = "cpu"
    out_dir: str | None = None
    resume_from: str | None = None
    save_every: int = 0
    use_native: bool = True


@dataclass(frozen=True, slots=True)
class NLHERNaDRoundStats:
    round_idx: int
    policy_loss: float
    value_loss: float
    entropy: float


@dataclass(frozen=True, slots=True)
class NLHERNaDResult:
    history: list[NLHERNaDRoundStats]
    net: ActionSequenceTransformer
    checkpoint_path: str | None


@dataclass(frozen=True, slots=True)
class _TrainingRun:
    net: ActionSequenceTransformer
    reg_net: ActionSequenceTransformer
    opt: torch.optim.Optimizer
    completed_rounds: int


@dataclass(slots=True)
class _StepRecord:
    seq: EncodedSequence
    legal_mask: list[bool]
    action_idx: AbstractActionId
    behav_log_p: float
    reg_log_p: float
    reward: float = 0.0


def _with_empty_seats(st: NLHEState, num_empty: int, rng: np.random.Generator) -> NLHEState:
    stacks = st.initial_stacks.copy()
    for offset in rng.choice(NUM_SEATS - 1, size=num_empty, replace=False).tolist():
        stacks[(st.button + 1 + offset) % NUM_SEATS] = 0
    return deal_hand(
        button=st.button, stacks=stacks, hole=st.hole, board=st.board, hand_ranks=st.hand_ranks
    )


def sample_six_seat_hands(
    rng: np.random.Generator, count: int, num_active: int, *, stack_mode: StackMode = "variable"
) -> list[NLHEState]:
    """Deal 6-seat tables with `num_active` funded seats, always including the button."""
    hands = sample_random_hands(rng, count, num_seats=NUM_SEATS, stack_mode=stack_mode)
    if num_active == NUM_SEATS:
        return hands
    return [_with_empty_seats(st, NUM_SEATS - num_active, rng) for st in hands]


def _sample_hands(rng: np.random.Generator, count: int, cfg: NLHERNaDConfig) -> list[NLHEState]:
    unique_n, counts = np.unique(
        rng.integers(cfg.min_players, cfg.max_players + 1, size=count), return_counts=True
    )
    return [
        st
        for n, c in zip(unique_n.tolist(), counts.tolist(), strict=True)
        for st in sample_six_seat_hands(rng, c, n)
    ]


def _sample_policy(
    net: ActionSequenceTransformer,
    reg_net: ActionSequenceTransformer,
    rng: np.random.Generator,
    dev: torch.device,
    *infosets_and_legal_mask: np.ndarray | torch.Tensor,
) -> tuple[list[AbstractActionId], np.ndarray, np.ndarray]:
    *batch, mask_t = (torch.as_tensor(col, device=dev) for col in infosets_and_legal_mask)
    with torch.no_grad():
        log_p = masked_log_softmax(net(*batch)[0], mask_t)
        reg_lp = masked_log_softmax(reg_net(*batch)[0], mask_t)
        probs = torch.where(mask_t, torch.exp(log_p), torch.zeros_like(log_p))
        prob_np, lp_np, reg_np = probs.cpu().numpy(), log_p.cpu().numpy(), reg_lp.cpu().numpy()
    actions = sample_abstract_actions(prob_np, rng)
    taken = np.arange(len(actions)), actions
    return actions, lp_np[taken], reg_np[taken]


def collect_trajectories(
    net: ActionSequenceTransformer,
    reg_net: ActionSequenceTransformer,
    rng: np.random.Generator,
    cfg: NLHERNaDConfig,
    dev: torch.device,
) -> list[list[_StepRecord]]:
    states = _sample_hands(rng, cfg.hands_per_round, cfg)
    trajs: dict[tuple[int, int], list[_StepRecord]] = {}
    hb_cache: HandBoardCache = {}
    while live := [i for i, st in enumerate(states) if not st.is_terminal]:
        legals = [states[i].legal_actions() for i in live]
        masks = [lg.mask() for lg in legals]
        seqs = encode_action_sequences_batch([states[i] for i in live], legals, hb_cache=hb_cache)
        batch = collate_sequences(seqs, dev)
        mask_t = torch.as_tensor(masks, dtype=torch.bool, device=dev)
        actions, log_ps, reg_log_ps = _sample_policy(net, reg_net, rng, dev, *batch, mask_t)
        for row, (hand_i, act_idx) in enumerate(zip(live, actions, strict=True)):
            st = states[hand_i]
            actor = st.acting_seat
            lp, r_lp = float(log_ps[row]), float(reg_log_ps[row])
            num_opponents = sum(stack > 0 for stack in st.initial_stacks) - 1
            kl_s = cfg.eta * (lp - r_lp) / num_opponents
            for s in range(st.num_seats):
                if s != actor and (hand_i, s) in trajs:
                    trajs[(hand_i, s)][-1].reward += kl_s
            trajs.setdefault((hand_i, actor), []).append(
                _StepRecord(seqs[row], masks[row], act_idx, lp, r_lp)
            )
            apply_abstract_action(st, act_idx, legals[row], in_place=True)
    for (hand_i, seat), steps in trajs.items():
        steps[-1].reward += states[hand_i].payoffs[seat] / float(states[hand_i].big_blind)
    return list(trajs.values())


def _pack_trajectories(trajs: list[list[_StepRecord]]) -> NativeRNaDBatch:
    flat = [rec for traj in trajs for rec in traj]
    scalars = np.array([(r.behav_log_p, r.reg_log_p, r.reward) for r in flat], dtype=np.float32)
    return NativeRNaDBatch(
        *(np.stack([getattr(r.seq, col) for r in flat]) for col in EncodedSequence.__slots__),
        legal_mask=np.array([r.legal_mask for r in flat]),
        actions=np.array([r.action_idx for r in flat], dtype=np.int32),
        behav_log_p=scalars[:, 0],
        reg_log_p=scalars[:, 1],
        rewards=scalars[:, 2],
        traj_lengths=np.array([len(traj) for traj in trajs], dtype=np.int32),
    )


def _native_table_mix(cfg: NLHERNaDConfig) -> tuple[int, int]:
    """Heads-up and 3-5 player percentages that make every configured table size equally likely."""
    lo, hi = cfg.min_players, cfg.max_players
    sizes = range(lo, hi + 1)
    shorthanded = sum(n in sizes for n in (3, 4, 5))
    if not 2 <= lo <= hi <= NUM_SEATS or shorthanded not in (0, 3):
        raise ValueError(f"Native rollouts cannot deal {lo}-{hi} player tables; use --no-native")
    return 100 * (2 in sizes) // len(sizes), 100 * shorthanded // len(sizes)


def _collect_batch(
    run: _TrainingRun, rng: np.random.Generator, cfg: NLHERNaDConfig, dev: torch.device
) -> NativeRNaDBatch:
    if not cfg.use_native:
        return _pack_trajectories(collect_trajectories(run.net, run.reg_net, rng, cfg, dev))
    infer = partial(_sample_policy, run.net, run.reg_net, rng, dev)
    seed = int(rng.integers(1 << 63))
    return run_native_rnad_rollout(
        infer, cfg.hands_per_round, *_native_table_mix(cfg), eta=cfg.eta, seed=seed
    )


def _rnad_update(
    net: ActionSequenceTransformer,
    opt: torch.optim.Optimizer,
    batch: NativeRNaDBatch,
    cfg: NLHERNaDConfig,
    dev: torch.device,
) -> tuple[float, float, float]:
    to_t = partial(torch.as_tensor, device=dev)
    mask_t, act_t, rew_t = to_t(batch.legal_mask), to_t(batch.actions).long(), to_t(batch.rewards)
    behav_lp, reg_lp = to_t(batch.behav_log_p), to_t(batch.reg_log_p)
    inputs = (batch.card_ids, batch.state_feats, batch.action_tokens, batch.action_pad_mask)
    logits, values = net(*map(to_t, inputs))
    log_p = masked_log_softmax(logits, mask_t)
    probs = torch.where(mask_t, torch.exp(log_p), torch.zeros_like(log_p))
    v_det, lp_det = values.detach(), log_p.gather(1, act_t.unsqueeze(1)).squeeze(1).detach()
    lengths = batch.traj_lengths
    valid = torch.as_tensor(np.arange(lengths.max()) < lengths[:, None], device=dev)
    steps = valid.nonzero(as_tuple=True)

    def pad(per_step: torch.Tensor) -> torch.Tensor:
        return per_step.new_zeros(valid.shape).index_put_(steps, per_step)

    vt, adv = vtrace_regularized_returns_batch(
        pad(rew_t), pad(v_det), pad(lp_det), pad(behav_lp), pad(reg_lp), valid, eta=cfg.eta
    )
    v_targets = vt[steps]
    adv_matrix = torch.zeros_like(logits).scatter_(1, act_t.unsqueeze(1), adv[steps].unsqueeze(1))
    p_loss = neurd_policy_loss(logits, mask_t, adv_matrix, step_size=0.15)
    v_loss = 0.5 * F.smooth_l1_loss(values, v_targets)
    opt.zero_grad(set_to_none=True)
    (p_loss + v_loss).backward()
    torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0)
    opt.step()
    ent = -(probs * torch.where(mask_t, log_p, torch.zeros_like(log_p))).sum(-1).mean()
    return float(p_loss.item()), float(v_loss.item()), float(ent.detach().item())


def read_rnad_checkpoint(path: str | Path) -> tuple[dict[object, object], NLHERNaDConfig]:
    """Read a checkpoint payload and its validated config; raises ValueError if it is invalid."""
    try:
        with torch.serialization.safe_globals([NLHERNaDConfig]):
            payload = torch.load(Path(path), map_location="cpu", weights_only=True)
    except (pickle.UnpicklingError, RuntimeError, EOFError) as exc:
        raise ValueError(f"{path} is not a readable RNaD checkpoint") from exc
    if not isinstance(payload, dict):
        raise ValueError("RNaD checkpoint must be a mapping")
    config = payload.get("config")
    if not isinstance(config, NLHERNaDConfig):
        raise ValueError("RNaD checkpoint is missing its NLHERNaDConfig")
    if type(config.d_model) is not int or config.d_model <= 0:
        raise ValueError(f"RNaD checkpoint d_model must be positive, got {config.d_model!r}")
    return payload, config


def net_from_checkpoint(
    payload: dict[object, object], d_model: int, key: str = "state_dict"
) -> ActionSequenceTransformer:
    """Build the network stored under `key`; raises ValueError if its weights are invalid."""
    state_dict = payload.get(key)
    if not isinstance(state_dict, dict) or not all(isinstance(k, str) for k in state_dict):
        raise ValueError(f"RNaD checkpoint is missing its {key}")
    try:
        net = ActionSequenceTransformer(d_model=d_model)
        net.load_state_dict(state_dict)
    except (AssertionError, RuntimeError) as exc:
        raise ValueError(f"RNaD checkpoint {key} weights do not match its architecture") from exc
    if not all(torch.isfinite(weight).all() for weight in net.state_dict().values()):
        raise ValueError(f"RNaD checkpoint {key} contains non-finite weights")
    return net


def _restore_optimizer(opt: torch.optim.Optimizer, saved: object, lr: float) -> None:
    if not isinstance(saved, dict):
        raise ValueError("RNaD checkpoint opt_state_dict must be a mapping")
    try:
        opt.load_state_dict(saved)
        moments_match = all(
            opt.state[p][key].shape == p.shape and bool(torch.isfinite(opt.state[p][key]).all())
            for p in opt.param_groups[0]["params"]
            for key in ("exp_avg", "exp_avg_sq")
        )
    except (AttributeError, KeyError, TypeError, ValueError) as exc:
        raise ValueError("RNaD checkpoint opt_state_dict is malformed") from exc
    if not moments_match:
        raise ValueError("RNaD checkpoint opt_state_dict does not match its network")
    opt.param_groups[0]["lr"] = lr


def _resume_run(path: str, cfg: NLHERNaDConfig, dev: torch.device) -> _TrainingRun:
    payload, saved = read_rnad_checkpoint(path)
    if saved.d_model != cfg.d_model:
        raise ValueError(f"RNaD checkpoint d_model {saved.d_model} != configured {cfg.d_model}")
    completed = payload.get("round_idx", saved.rounds)
    if type(completed) is not int or completed < 0:
        raise ValueError(f"RNaD checkpoint round_idx must be non-negative, got {completed!r}")
    net = net_from_checkpoint(payload, cfg.d_model).to(dev)
    reg_key = "reg_state_dict" if "reg_state_dict" in payload else "state_dict"
    reg_net = net_from_checkpoint(payload, cfg.d_model, reg_key).to(dev).eval()
    opt = torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    if "opt_state_dict" in payload:
        _restore_optimizer(opt, payload["opt_state_dict"], cfg.lr)
    return _TrainingRun(net, reg_net, opt, completed)


def _start_run(cfg: NLHERNaDConfig, dev: torch.device) -> _TrainingRun:
    if cfg.resume_from is not None:
        return _resume_run(cfg.resume_from, cfg, dev)
    torch.manual_seed(cfg.seed)
    net = ActionSequenceTransformer(d_model=cfg.d_model).to(dev)
    opt = torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    return _TrainingRun(net, copy.deepcopy(net).eval(), opt, 0)


def _save_checkpoint(path: Path, cfg: NLHERNaDConfig, run: _TrainingRun, round_idx: int) -> None:
    atomic_torch_save(
        {
            "config": cfg,
            "state_dict": run.net.state_dict(),
            "reg_state_dict": run.reg_net.state_dict(),
            "opt_state_dict": run.opt.state_dict(),
            "round_idx": round_idx,
        },
        path,
    )


def train_rnad_nlhe(cfg: NLHERNaDConfig) -> NLHERNaDResult:
    """Train a 2-6 player variable-stack NLHE ActionSequenceTransformer with RNaD."""
    dev = torch.device(cfg.device)
    run = _start_run(cfg, dev)
    rng = np.random.default_rng([cfg.seed, run.completed_rounds])
    path = None if cfg.out_dir is None else Path(cfg.out_dir) / "rnad_nlhe.pt"
    history: list[NLHERNaDRoundStats] = []
    last_round = run.completed_rounds + cfg.rounds
    for rnd in range(run.completed_rounds + 1, last_round + 1):
        batch = _collect_batch(run, rng, cfg, dev)
        p_loss, v_loss, entropy = _rnad_update(run.net, run.opt, batch, cfg, dev)
        if rnd % cfg.anchor_every == 0:
            run.reg_net.load_state_dict(run.net.state_dict())
        history.append(NLHERNaDRoundStats(rnd, p_loss, v_loss, entropy))
        periodic = cfg.save_every > 0 and rnd % cfg.save_every == 0
        if path is not None and (periodic or rnd == last_round):
            _save_checkpoint(path, cfg, run, rnd)
    return NLHERNaDResult(history, run.net, None if path is None else str(path))
