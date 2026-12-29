"""Multi-player (2-9 seat) variable-stack NLHE RNaD trainer over ActionSequenceTransformer."""

from __future__ import annotations

import copy
import math
import pickle
from collections.abc import Callable, Iterable
from dataclasses import dataclass, fields, replace
from functools import partial
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from deepcfr.evaluator import sample_abstract_actions
from deepcfr.features import HandBoardCache
from deepcfr.games.abstraction import AbstractActionId
from deepcfr.games.icm import prize_values
from deepcfr.games.nlhe6max import apply_abstract_action
from deepcfr.games.nlhe6max_state import FULL_RING_SEATS, NLHEState
from deepcfr.games.tables import TableBatch, deal_tables, sample_tables
from deepcfr.native.rnad_rollout import (
    NativeRNaDBatch,
    run_native_rnad_rollout,
    take_trajectories,
)
from deepcfr.train_state import atomic_torch_save

from .engine import masked_log_softmax, neurd_policy_loss, vtrace_regularized_returns_batch
from .input_layout import widen_saved_inputs
from .transformer import (
    ActionSequenceTransformer,
    EncodedSequence,
    encode_action_sequences_batch,
)

NLHE_REWARD_SCALE = 50.0
_EXPLORED_HANDS = 0.6
_ARCHITECTURE_FIELDS = ("d_model", "nhead", "num_layers")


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
    nhead: int = 4
    num_layers: int = 2
    micro_batch_size: int = 2048
    anchor_ema: float = 0.0
    min_lr: float | None = None
    exploration_eps: float = 0.0
    update_epochs: int = 1
    min_stack_bb: float = 20.0
    max_stack_bb: float = 200.0
    tournament_share: float = 0.0
    odd_seat_share: float = 0.0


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
    ema_net: ActionSequenceTransformer | None


@dataclass(slots=True)
class _StepRecord:
    seq: EncodedSequence
    legal_mask: list[bool]
    action_idx: AbstractActionId
    behav_log_p: float
    reg_log_p: float
    reward: float = 0.0


def sample_training_tables(rng: np.random.Generator, cfg: NLHERNaDConfig) -> TableBatch:
    return sample_tables(
        rng,
        cfg.hands_per_round,
        players=(cfg.min_players, cfg.max_players),
        stack_range_bb=(cfg.min_stack_bb, cfg.max_stack_bb),
        tournament_share=cfg.tournament_share,
    )


def forward_float32(
    net: ActionSequenceTransformer, inputs: Iterable[torch.Tensor], dev: torch.device
) -> tuple[torch.Tensor, torch.Tensor]:
    with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=dev.type == "cuda"):
        logits, values = net(*inputs)
    return logits.float(), values.float()


def _sample_explorers(rng: np.random.Generator, stacks: np.ndarray) -> np.ndarray:
    """Pick the one seat that explores in each hand, or -1 for the hands where nobody does.

    Nobody explores in the first hand, so that training always has decisions to learn from.
    """
    player = np.where(stacks > 0, rng.random(stacks.shape), -1.0).argmax(axis=1)
    hand = np.arange(len(stacks))
    return np.where(hand >= (1.0 - _EXPLORED_HANDS) * len(stacks), player, -1)


def _explore(log_p: torch.Tensor, legal_mask: torch.Tensor, share: torch.Tensor) -> torch.Tensor:
    """Mix each row's policy with a share of uniform play over the legal actions, in log-probs."""
    uniform = legal_mask / legal_mask.sum(dim=-1, keepdim=True).clamp(min=1)
    probs = (1.0 - share) * log_p.exp() + share * uniform
    return torch.where((share > 0.0) & legal_mask, probs.clamp(min=1e-12).log(), log_p)


@torch.no_grad()
def _sample_policy(
    net: ActionSequenceTransformer,
    reg_net: ActionSequenceTransformer,
    rng: np.random.Generator,
    dev: torch.device,
    exploration_eps: float,
    explorers: np.ndarray,
    *views: np.ndarray,
) -> tuple[list[AbstractActionId], np.ndarray, np.ndarray, np.ndarray]:
    """Act; return the actions' log-probs under the behavior, target, and anchor policies."""
    *columns, deciders = views
    *infosets, mask = (torch.as_tensor(column, device=dev) for column in columns)
    log_p = masked_log_softmax(forward_float32(net, infosets, dev)[0], mask)
    reg_lp = masked_log_softmax(forward_float32(reg_net, infosets, dev)[0], mask)
    hand, seat = np.divmod(deciders, FULL_RING_SEATS)
    explores = torch.as_tensor(explorers[hand] == seat, device=dev).unsqueeze(1)
    behav_lp = _explore(log_p, mask, exploration_eps * explores)
    actions = sample_abstract_actions((behav_lp.exp() * mask).cpu().numpy(), rng)
    taken = np.arange(len(actions)), actions
    behav_np, target_np, reg_np = (lp.cpu().numpy()[taken] for lp in (behav_lp, log_p, reg_lp))
    return actions, behav_np, target_np, reg_np


def rewards_bb(state: NLHEState) -> np.ndarray:
    """What each seat gained in a finished hand: chips, or their value in prize money."""
    chips = np.array(state.payoffs, dtype=np.float64)
    if state.stakes is not None:
        before = state.stakes.stacks
        chips = prize_values(state.stakes, before + chips) - prize_values(state.stakes, before)
    return chips / state.big_blind


def _collect_trajectories(
    act: Callable[..., tuple[list[AbstractActionId], np.ndarray, np.ndarray, np.ndarray]],
    tables: TableBatch,
    rng: np.random.Generator,
    eta: float,
) -> dict[int, list[_StepRecord]]:
    """Play hands in Python; key each seat's decisions as in `NativeRNaDBatch.deciders`."""
    states = list(deal_tables(rng, tables))
    trajs: dict[int, list[_StepRecord]] = {}
    hb_cache: HandBoardCache = {}
    while live := [i for i, st in enumerate(states) if not st.is_terminal]:
        legals = [states[i].legal_actions() for i in live]
        masks = [lg.mask() for lg in legals]
        seqs = encode_action_sequences_batch([states[i] for i in live], legals, hb_cache=hb_cache)
        batch = [np.stack([getattr(seq, c) for seq in seqs]) for c in EncodedSequence.__slots__]
        deciders = np.array([FULL_RING_SEATS * i + states[i].acting_seat for i in live])
        actions, behav_lps, target_lps, reg_lps = act(*batch, np.array(masks), deciders)
        for row, (hand_i, act_idx) in enumerate(zip(live, actions, strict=True)):
            st = states[hand_i]
            actor = st.acting_seat
            target_lp, reg_lp = float(target_lps[row]), float(reg_lps[row])
            num_opponents = sum(stack > 0 for stack in st.initial_stacks) - 1
            kl_s = eta * (target_lp - reg_lp) / num_opponents
            for s in range(st.num_seats):
                if s != actor and (steps := trajs.get(FULL_RING_SEATS * hand_i + s)):
                    steps[-1].reward += kl_s
            trajs.setdefault(FULL_RING_SEATS * hand_i + actor, []).append(
                _StepRecord(seqs[row], masks[row], act_idx, float(behav_lps[row]), reg_lp)
            )
            apply_abstract_action(st, act_idx, legals[row], in_place=True)
    rewards = [rewards_bb(st) for st in states]
    for decider, steps in trajs.items():
        hand_i, seat = divmod(decider, FULL_RING_SEATS)
        steps[-1].reward += float(rewards[hand_i][seat])
    return trajs


def _pack_trajectories(trajs: dict[int, list[_StepRecord]], tables: TableBatch) -> NativeRNaDBatch:
    flat = [rec for traj in trajs.values() for rec in traj]
    scalars = np.array([(r.behav_log_p, r.reg_log_p, r.reward) for r in flat], dtype=np.float32)
    return NativeRNaDBatch(
        *(np.stack([getattr(r.seq, col) for r in flat]) for col in EncodedSequence.__slots__),
        legal_mask=np.array([r.legal_mask for r in flat]),
        actions=np.array([r.action_idx for r in flat], dtype=np.int32),
        behav_log_p=scalars[:, 0],
        reg_log_p=scalars[:, 1],
        rewards=scalars[:, 2],
        traj_lengths=np.array([len(traj) for traj in trajs.values()], dtype=np.int32),
        deciders=np.array(list(trajs)),
        depths_bb=tables.most_to_lose_bb(*np.divmod(np.array(list(trajs)), FULL_RING_SEATS)),
    )


def collect_batch(
    net: ActionSequenceTransformer,
    reg_net: ActionSequenceTransformer,
    tables: TableBatch,
    rng: np.random.Generator,
    cfg: NLHERNaDConfig,
    dev: torch.device,
) -> NativeRNaDBatch:
    """Play the tables, and keep the decisions made while everybody else played the policy."""
    explorers = np.full(len(tables), -1)
    if cfg.exploration_eps > 0.0:
        explorers = _sample_explorers(rng, tables.stacks)
    act = partial(_sample_policy, net, reg_net, rng, dev, cfg.exploration_eps, explorers)
    if cfg.use_native:
        batch = run_native_rnad_rollout(act, tables, eta=cfg.eta)
    else:
        batch = _pack_trajectories(_collect_trajectories(act, tables, rng, cfg.eta), tables)
    hand, seat = np.divmod(batch.deciders, FULL_RING_SEATS)
    met_no_explorer = (explorers[hand] < 0) | (explorers[hand] == seat)
    return take_trajectories(batch, np.flatnonzero(met_no_explorer))


def _sorted_by_history_length(batch: NativeRNaDBatch) -> NativeRNaDBatch:
    """Group trajectories of similar history length so that micro-batches need little padding."""
    history = (~batch.action_pad_mask).sum(axis=1)
    longest = history[np.cumsum(batch.traj_lengths) - 1]
    return take_trajectories(batch, np.argsort(longest, kind="stable"))


@torch.no_grad()
def _regularized_targets(
    net: ActionSequenceTransformer,
    inputs: list[torch.Tensor],
    mask_t: torch.Tensor,
    batch: NativeRNaDBatch,
    cfg: NLHERNaDConfig,
    dev: torch.device,
) -> tuple[torch.Tensor, torch.Tensor, float]:
    """Compute value targets, `[N, A]` advantages, and mean entropy under the current policy."""
    to_t = partial(torch.as_tensor, device=dev)
    chunks = zip(*(col.split(cfg.micro_batch_size) for col in inputs), strict=True)
    outputs = [forward_float32(net, chunk, dev) for chunk in chunks]
    logits, values = (torch.cat(column) for column in zip(*outputs, strict=True))
    log_p = masked_log_softmax(logits, mask_t)
    act_t = to_t(batch.actions).long().unsqueeze(1)
    lengths = batch.traj_lengths
    valid = to_t(np.arange(lengths.max()) < lengths[:, None])
    steps = valid.nonzero(as_tuple=True)

    def pad(per_step: torch.Tensor) -> torch.Tensor:
        return per_step.new_zeros(valid.shape).index_put_(steps, per_step)

    taken_lp = log_p.gather(1, act_t).squeeze(1)
    rew_t, behav_lp, reg_lp = map(to_t, (batch.rewards, batch.behav_log_p, batch.reg_log_p))
    vt, adv = vtrace_regularized_returns_batch(
        pad(rew_t), pad(values), pad(taken_lp), pad(behav_lp), pad(reg_lp), valid, eta=cfg.eta
    )
    adv_matrix = torch.zeros_like(logits).scatter_(1, act_t, adv[steps].unsqueeze(1))
    entropy = -torch.where(mask_t, torch.exp(log_p) * log_p, 0.0).sum(-1).mean()
    return vt[steps], adv_matrix, float(entropy.item())


def _reward_scales(depths_bb: np.ndarray) -> np.ndarray:
    """What to divide big blinds by: pots grow with the stacks, but slower than they do."""
    return NLHE_REWARD_SCALE * np.sqrt(depths_bb / 100.0)


def fit_rollout(
    net: ActionSequenceTransformer,
    opt: torch.optim.Optimizer,
    batch: NativeRNaDBatch,
    cfg: NLHERNaDConfig,
    dev: torch.device,
) -> tuple[float, float, float]:
    """Fit the rollout policy's targets with one full-batch optimizer step per update epoch."""
    batch = _sorted_by_history_length(batch)
    columns = (batch.card_ids, batch.state_feats, batch.action_tokens, batch.action_pad_mask)
    inputs = [torch.as_tensor(col, device=dev) for col in columns]
    mask_t = torch.as_tensor(batch.legal_mask, device=dev)
    v_targets, adv_matrix, entropy = _regularized_targets(net, inputs, mask_t, batch, cfg, dev)
    scales = np.repeat(_reward_scales(batch.depths_bb), batch.traj_lengths)
    scale_t = torch.as_tensor(scales, dtype=torch.float32, device=dev)
    per_step = (*inputs, mask_t, v_targets, adv_matrix, scale_t)
    losses = torch.zeros(2, device=dev)
    for _ in range(cfg.update_epochs):
        losses.zero_()
        opt.zero_grad(set_to_none=True)
        for *chunk, mask, v_target, adv, scale in zip(
            *(col.split(cfg.micro_batch_size) for col in per_step), strict=True
        ):
            logits, values = forward_float32(net, chunk, dev)
            p_loss = neurd_policy_loss(
                logits, mask, adv / scale.unsqueeze(1), step_size=0.10, adv_clip=100.0
            )
            v_loss = 0.5 * F.mse_loss(values / scale, v_target / scale)
            weighted = torch.stack((p_loss, v_loss)) * (len(mask) / len(mask_t))
            weighted.sum().backward()
            losses += weighted.detach()
        torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0)
        opt.step()
    return float(losses[0].item()), float(losses[1].item()), entropy


@torch.no_grad()
def _update_ema(
    ema_net: ActionSequenceTransformer, net: ActionSequenceTransformer, rate: float
) -> None:
    for ema_param, param in zip(ema_net.parameters(), net.parameters(), strict=True):
        ema_param.lerp_(param, rate)


def cosine_lr(cfg: NLHERNaDConfig, finished_rounds: int) -> float:
    """Decay from `lr` in this run's first round to `min_lr` in its last, if `min_lr` is set."""
    if cfg.min_lr is None:
        return cfg.lr
    progress = finished_rounds / max(cfg.rounds - 1, 1)
    return cfg.min_lr + (cfg.lr - cfg.min_lr) * 0.5 * (1.0 + math.cos(math.pi * progress))


def _build_net(cfg: NLHERNaDConfig) -> ActionSequenceTransformer:
    return ActionSequenceTransformer(
        d_model=cfg.d_model, nhead=cfg.nhead, num_layers=cfg.num_layers
    )


def validate_config(cfg: NLHERNaDConfig) -> None:
    for name in (*_ARCHITECTURE_FIELDS, "micro_batch_size", "update_epochs"):
        value = getattr(cfg, name)
        if type(value) is not int or value <= 0:
            raise ValueError(f"RNaD {name} must be a positive integer, got {value!r}")
    if cfg.d_model % cfg.nhead != 0:
        raise ValueError(f"RNaD d_model {cfg.d_model} must be divisible by nhead {cfg.nhead}")
    if type(cfg.anchor_ema) not in (int, float) or not 0.0 <= cfg.anchor_ema <= 1.0:
        raise ValueError(f"RNaD anchor_ema must be a number in [0, 1], got {cfg.anchor_ema!r}")
    eps = cfg.exploration_eps
    if type(eps) not in (int, float) or not 0.0 <= eps < 1.0:
        raise ValueError(f"RNaD exploration_eps must be a number in [0, 1), got {eps!r}")
    if not 2.0 <= cfg.min_stack_bb <= cfg.max_stack_bb < math.inf:
        raise ValueError(
            f"RNaD needs 2 <= min_stack_bb <= max_stack_bb, got {cfg.min_stack_bb}..{cfg.max_stack_bb}"
        )
    for name in ("tournament_share", "odd_seat_share"):
        if not 0.0 <= getattr(cfg, name) <= 1.0:
            raise ValueError(f"RNaD {name} must be in [0, 1], got {getattr(cfg, name)}")
    if cfg.min_lr is not None and (
        type(cfg.min_lr) not in (int, float) or not 0.0 < cfg.min_lr <= cfg.lr < math.inf
    ):
        raise ValueError(f"RNaD min_lr must be a number in (0, lr={cfg.lr}], got {cfg.min_lr!r}")


def _with_defaults_for_unsaved_fields(saved: NLHERNaDConfig) -> NLHERNaDConfig:
    """Slotted dataclasses unpickle with fields added since the save left unset."""
    present = {f.name: getattr(saved, f.name) for f in fields(saved) if hasattr(saved, f.name)}
    return replace(NLHERNaDConfig(), **present)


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
    config = _with_defaults_for_unsaved_fields(config)
    widen_saved_inputs(payload)
    validate_config(config)
    return payload, config


def net_from_checkpoint(
    payload: dict[object, object], cfg: NLHERNaDConfig, key: str = "state_dict"
) -> ActionSequenceTransformer:
    """Build the network stored under `key`; raises ValueError if its weights are invalid."""
    state_dict = payload.get(key)
    if not isinstance(state_dict, dict) or not all(isinstance(k, str) for k in state_dict):
        raise ValueError(f"RNaD checkpoint is missing its {key}")
    net = _build_net(cfg)
    try:
        net.load_state_dict(state_dict)
    except RuntimeError as exc:
        raise ValueError(f"RNaD checkpoint {key} weights do not match its architecture") from exc
    if not all(torch.isfinite(weight).all() for weight in net.state_dict().values()):
        raise ValueError(f"RNaD checkpoint {key} contains non-finite weights")
    return net


def policy_net_from_checkpoint(
    payload: dict[object, object], cfg: NLHERNaDConfig
) -> ActionSequenceTransformer:
    """Build the policy to play: the EMA of the trained weights if the run kept one."""
    key = "ema_state_dict" if "ema_state_dict" in payload else "state_dict"
    return net_from_checkpoint(payload, cfg, key)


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
    for name in _ARCHITECTURE_FIELDS:
        found, wanted = getattr(saved, name), getattr(cfg, name)
        if found != wanted:
            raise ValueError(f"RNaD checkpoint {name} {found} != configured {wanted}")
    completed = payload.get("round_idx", saved.rounds)
    if type(completed) is not int or completed < 0:
        raise ValueError(f"RNaD checkpoint round_idx must be non-negative, got {completed!r}")
    net = net_from_checkpoint(payload, cfg).to(dev)
    reg_key = "reg_state_dict" if "reg_state_dict" in payload else "state_dict"
    reg_net = net_from_checkpoint(payload, cfg, reg_key).to(dev).eval()
    opt = torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    if "opt_state_dict" in payload:
        _restore_optimizer(opt, payload["opt_state_dict"], cfg.lr)
    ema_net = None
    if cfg.anchor_ema > 0.0:
        ema_net = policy_net_from_checkpoint(payload, cfg).to(dev).eval()
    return _TrainingRun(net, reg_net, opt, completed, ema_net)


def _start_run(cfg: NLHERNaDConfig, dev: torch.device) -> _TrainingRun:
    if cfg.resume_from is not None:
        return _resume_run(cfg.resume_from, cfg, dev)
    torch.manual_seed(cfg.seed)
    net = _build_net(cfg).to(dev)
    opt = torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    ema_net = copy.deepcopy(net).eval() if cfg.anchor_ema > 0.0 else None
    return _TrainingRun(net, copy.deepcopy(net).eval(), opt, 0, ema_net)


def _save_checkpoint(path: Path, cfg: NLHERNaDConfig, run: _TrainingRun, round_idx: int) -> None:
    ema = {} if run.ema_net is None else {"ema_state_dict": run.ema_net.state_dict()}
    atomic_torch_save(
        {
            "config": cfg,
            "state_dict": run.net.state_dict(),
            "reg_state_dict": run.reg_net.state_dict(),
            "opt_state_dict": run.opt.state_dict(),
            "round_idx": round_idx,
            **ema,
        },
        path,
    )


@dataclass(frozen=True, slots=True)
class Coach:
    """Teaches a network at the tables it `knows`, in place of self-play."""

    knows: Callable[[TableBatch], np.ndarray]
    teach: Callable[[ActionSequenceTransformer, torch.optim.Optimizer, TableBatch], None]


def _coach_known_tables(coach: Coach, run: _TrainingRun, tables: TableBatch) -> TableBatch:
    """Let the coach teach at the tables it knows and return the others."""
    known = coach.knows(tables)
    if known.all():
        raise ValueError("The coach knows every table, which leaves none for self-play")
    if known.any():
        coach.teach(run.net, run.opt, tables.take(np.flatnonzero(known)))
    return tables.take(np.flatnonzero(~known))


def train_rnad_nlhe(cfg: NLHERNaDConfig, coach: Coach | None = None) -> NLHERNaDResult:
    """Train a 2-9 player variable-stack NLHE ActionSequenceTransformer with RNaD.

    Self-play and a coach must not share tables: they pull towards different policies.
    """
    validate_config(cfg)
    dev = torch.device(cfg.device)
    run = _start_run(cfg, dev)
    policy_net = run.net if run.ema_net is None else run.ema_net
    rng = np.random.default_rng([cfg.seed, run.completed_rounds])
    path = None if cfg.out_dir is None else Path(cfg.out_dir) / "rnad_nlhe.pt"
    history: list[NLHERNaDRoundStats] = []
    last_round = run.completed_rounds + cfg.rounds
    for rnd in range(run.completed_rounds + 1, last_round + 1):
        run.opt.param_groups[0]["lr"] = cosine_lr(cfg, rnd - run.completed_rounds - 1)
        tables = sample_training_tables(rng, cfg)
        if coach is not None:
            tables = _coach_known_tables(coach, run, tables)
        batch = collect_batch(run.net, run.reg_net, tables, rng, cfg, dev)
        p_loss, v_loss, entropy = fit_rollout(run.net, run.opt, batch, cfg, dev)
        if run.ema_net is not None:
            _update_ema(run.ema_net, run.net, cfg.anchor_ema)
        if rnd % cfg.anchor_every == 0:
            run.reg_net.load_state_dict(policy_net.state_dict())
        history.append(NLHERNaDRoundStats(rnd, p_loss, v_loss, entropy))
        periodic = cfg.save_every > 0 and rnd % cfg.save_every == 0
        if path is not None and (periodic or rnd == last_round):
            _save_checkpoint(path, cfg, run, rnd)
    return NLHERNaDResult(history, policy_net, None if path is None else str(path))
