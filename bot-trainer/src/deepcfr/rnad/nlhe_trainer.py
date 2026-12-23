"""Multi-player (2-6 seat) variable-stack NLHE RNaD trainer over ActionSequenceTransformer."""

from __future__ import annotations

import copy
import pickle
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from deepcfr.games.abstraction import ABSTRACT_ACTION_IDS, NUM_ACTIONS
from deepcfr.games.nlhe6max import apply_abstract_action, sample_random_hands
from deepcfr.games.nlhe6max_state import NLHEState

from .engine import masked_log_softmax, neurd_policy_loss, vtrace_regularized_returns
from .transformer import (
    ActionSequenceTransformer,
    EncodedSequence,
    collate_sequences,
    encode_action_sequence,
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


@dataclass(slots=True)
class _StepRecord:
    seq: EncodedSequence
    legal_mask: list[bool]
    action_idx: int
    behav_log_p: float
    reg_log_p: float
    reward: float = 0.0


def _sample_hands(rng: np.random.Generator, count: int, cfg: NLHERNaDConfig) -> list[NLHEState]:
    unique_n, counts = np.unique(
        rng.integers(cfg.min_players, cfg.max_players + 1, size=count), return_counts=True
    )
    return [
        st
        for n, c in zip(unique_n.tolist(), counts.tolist(), strict=True)
        for st in sample_random_hands(rng, c, num_seats=n, stack_mode="variable")
    ]


def collect_trajectories(
    net: ActionSequenceTransformer,
    reg_net: ActionSequenceTransformer,
    rng: np.random.Generator,
    cfg: NLHERNaDConfig,
    dev: torch.device,
) -> list[list[_StepRecord]]:
    states = _sample_hands(rng, cfg.hands_per_round, cfg)
    trajs: dict[tuple[int, int], list[_StepRecord]] = {}
    while live := [i for i, st in enumerate(states) if not st.is_terminal]:
        legals = [states[i].legal_actions() for i in live]
        masks = [lg.mask() for lg in legals]
        seqs = [encode_action_sequence(states[i], lg) for i, lg in zip(live, legals, strict=True)]
        batch = collate_sequences(seqs, dev)
        mask_t = torch.as_tensor(masks, dtype=torch.bool, device=dev)
        with torch.no_grad():
            log_p = masked_log_softmax(net(*batch)[0], mask_t)
            reg_lp = masked_log_softmax(reg_net(*batch)[0], mask_t)
            probs = torch.where(mask_t, torch.exp(log_p), torch.zeros_like(log_p))
            prob_np, lp_np, reg_np = probs.cpu().numpy(), log_p.cpu().numpy(), reg_lp.cpu().numpy()
        for row, hand_i in enumerate(live):
            st, p_row = states[hand_i], prob_np[row] / prob_np[row].sum()
            actor, act_idx = st.acting_seat, int(rng.choice(NUM_ACTIONS, p=p_row))
            lp, r_lp = float(lp_np[row, act_idx]), float(reg_np[row, act_idx])
            kl_s = cfg.eta * (lp - r_lp) / (st.num_seats - 1)
            for s in range(st.num_seats):
                if s != actor and (hand_i, s) in trajs:
                    trajs[(hand_i, s)][-1].reward += kl_s
            trajs.setdefault((hand_i, actor), []).append(
                _StepRecord(seqs[row], masks[row], act_idx, lp, r_lp)
            )
            apply_abstract_action(st, ABSTRACT_ACTION_IDS[act_idx], legals[row], in_place=True)
    for (hand_i, seat), steps in trajs.items():
        steps[-1].reward += states[hand_i].payoffs[seat] / float(states[hand_i].big_blind)
    return list(trajs.values())


def _rnad_update(
    net: ActionSequenceTransformer,
    opt: torch.optim.Optimizer,
    trajs: list[list[_StepRecord]],
    cfg: NLHERNaDConfig,
    dev: torch.device,
) -> tuple[float, float, float]:
    flat = [rec for traj in trajs for rec in traj]
    mask_t = torch.as_tensor([r.legal_mask for r in flat], dtype=torch.bool, device=dev)
    act_t = torch.as_tensor([r.action_idx for r in flat], dtype=torch.long, device=dev)
    scalars = torch.as_tensor(
        [(r.reward, r.behav_log_p, r.reg_log_p) for r in flat], dtype=torch.float32, device=dev
    )
    rew_t, behav_lp, reg_lp = scalars[:, 0], scalars[:, 1], scalars[:, 2]

    logits, values = net(*collate_sequences([r.seq for r in flat], dev))
    log_p = masked_log_softmax(logits, mask_t)
    probs = torch.where(mask_t, torch.exp(log_p), torch.zeros_like(log_p))
    v_det, lp_det = values.detach(), log_p.gather(1, act_t.unsqueeze(1)).squeeze(1).detach()
    v_targets, adv_matrix, cursor = torch.empty_like(values), torch.zeros_like(logits), 0
    for traj in trajs:
        sl = slice(cursor, cursor + len(traj))
        vt, adv = vtrace_regularized_returns(
            rew_t[sl], v_det[sl], lp_det[sl], behav_lp[sl], reg_lp[sl], eta=cfg.eta
        )
        v_targets[sl] = vt
        adv_matrix[torch.arange(sl.start, sl.stop, device=dev), act_t[sl]] = adv
        cursor = sl.stop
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


def train_rnad_nlhe(cfg: NLHERNaDConfig) -> NLHERNaDResult:
    """Train a 2-6 player variable-stack NLHE ActionSequenceTransformer with RNaD."""
    torch.manual_seed(cfg.seed)
    rng, dev = np.random.default_rng(cfg.seed), torch.device(cfg.device)
    net = ActionSequenceTransformer(d_model=cfg.d_model).to(dev)
    reg_net, opt = copy.deepcopy(net).eval(), torch.optim.AdamW(net.parameters(), lr=cfg.lr)
    history: list[NLHERNaDRoundStats] = []
    for rnd in range(1, cfg.rounds + 1):
        trajs = collect_trajectories(net, reg_net, rng, cfg, dev)
        p_loss, v_loss, entropy = _rnad_update(net, opt, trajs, cfg, dev)
        if rnd % cfg.anchor_every == 0:
            reg_net.load_state_dict(net.state_dict())
        history.append(NLHERNaDRoundStats(rnd, p_loss, v_loss, entropy))
    ckpt_path: str | None = None
    if cfg.out_dir is not None:
        path = Path(cfg.out_dir) / "rnad_nlhe.pt"
        path.parent.mkdir(parents=True, exist_ok=True)
        torch.save({"config": cfg, "state_dict": net.state_dict()}, path)
        ckpt_path = str(path)
    return NLHERNaDResult(history, net, ckpt_path)
