"""Deep CFR (arXiv:1811.00164) verification trainer on Leduc Hold'em.

Runs faithful External-Sampling Deep CFR with Linear CFR weighting on Leduc Hold'em
and measures exact exploitability against the compiled GPU-CFR oracle.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass

import torch

from deepcfr.games import leduc
from deepcfr.gpu_cfr import CompiledGame, compile_leduc, compute_exploitability
from deepcfr.networks import LeducNet, masked_softmax, regret_matching, train_network
from deepcfr.reservoir import ReservoirBuffer


@dataclass
class LeducDeepCFRConfig:
    iterations: int = 40
    traversals_per_iter: int = 500
    adv_train_steps: int = 300
    strat_train_steps: int = 1000
    batch_size: int = 256
    hidden_dim: int = 128
    lr: float = 1e-3
    buffer_capacity: int = 200_000
    seed: int = 42
    device: str = "cuda" if torch.cuda.is_available() else "cpu"
    use_cuda_graph: bool = True


@dataclass(frozen=True, slots=True)
class LeducEvalPoint:
    iteration: int
    exploitability: float
    adv_loss: float


@dataclass
class LeducDeepCFRResult:
    history: list[LeducEvalPoint]
    final_exploitability: float
    final_game_value_p0: float


def _sample_deal(rng: random.Random) -> leduc.LeducState:
    return rng.choice(leduc.chance_outcomes(leduc.initial_state()))[2]


def _deal_board(state: leduc.LeducState, rng: random.Random) -> leduc.LeducState:
    return rng.choice(leduc.chance_outcomes(state))[2]


@torch.no_grad()
def _build_strategy_cache(
    compiled: CompiledGame, adv_nets: list[LeducNet]
) -> dict[str, list[float]]:
    """Pre-evaluate both Advantage Networks on all Leduc infosets in 2 batched GPU passes."""
    cache: dict[str, list[float]] = {}
    feats = compiled.infoset_features
    mask = compiled.infoset_legal_mask
    for p in (0, 1):
        adv_nets[p].eval()
        p_idx = torch.nonzero(compiled.infoset_player == p, as_tuple=False).squeeze(-1)
        p_feats = feats.index_select(0, p_idx)
        p_mask = mask.index_select(0, p_idx)
        preds = adv_nets[p](p_feats)
        probs = regret_matching(preds, p_mask).cpu().tolist()
        for iid, prob_row in zip(p_idx.cpu().tolist(), probs, strict=True):
            cache[compiled.infoset_keys[iid]] = prob_row
    return cache


def _traverse_external(
    state: leduc.LeducState,
    traverser: leduc.LeducPlayer,
    strat_cache: dict[str, list[float]],
    rng: random.Random,
    adv_feats: list[list[float]],
    adv_masks: list[list[bool]],
    adv_targets: list[list[float]],
    strat_feats: list[list[float]],
    strat_masks: list[list[bool]],
    strat_targets: list[list[float]],
) -> float:
    """External-sampling MCCFR traversal (arXiv:1811.00164 Algorithm 2)."""
    if state.is_terminal:
        u0 = state.terminal_utility_p0()
        return u0 if traverser == 0 else -u0
    if state.is_chance:
        return _traverse_external(
            _deal_board(state, rng),
            traverser,
            strat_cache,
            rng,
            adv_feats,
            adv_masks,
            adv_targets,
            strat_feats,
            strat_masks,
            strat_targets,
        )

    legal = state.legal_actions()
    key = state.infoset_key()
    probs = strat_cache[key]
    mask = [a in legal for a in range(leduc.NUM_ACTIONS)]

    if state.acting == traverser:
        action_vals = [0.0] * leduc.NUM_ACTIONS
        node_val = 0.0
        for a in legal:
            v_a = _traverse_external(
                leduc.apply_action(state, a),
                traverser,
                strat_cache,
                rng,
                adv_feats,
                adv_masks,
                adv_targets,
                strat_feats,
                strat_masks,
                strat_targets,
            )
            action_vals[a] = v_a
            node_val += probs[a] * v_a

        regrets = [(action_vals[a] - node_val) if mask[a] else 0.0 for a in range(leduc.NUM_ACTIONS)]
        adv_feats.append(state.encode_features())
        adv_masks.append(mask)
        adv_targets.append(regrets)
        return node_val
    else:
        strat_feats.append(state.encode_features())
        strat_masks.append(mask)
        strat_targets.append(probs)

        chosen = _sample_legal_action(legal, probs, rng)
        return _traverse_external(
            leduc.apply_action(state, chosen),
            traverser,
            strat_cache,
            rng,
            adv_feats,
            adv_masks,
            adv_targets,
            strat_feats,
            strat_masks,
            strat_targets,
        )


def _sample_legal_action(
    legal: list[leduc.LeducAction], probs: list[float], rng: random.Random
) -> leduc.LeducAction:
    total = 0.0
    last_pos: leduc.LeducAction | None = None
    for a in legal:
        p = probs[a]
        if not math.isfinite(p) or p < 0.0:
            raise ValueError(f"Invalid probability {p!r} for legal action {a}")
        if p > 0.0:
            total += p
            last_pos = a
    if not math.isfinite(total) or total <= 0.0 or last_pos is None:
        raise ValueError(f"Invalid zero-sum probability distribution over legal actions {legal}")
    r = rng.random() * total
    cum = 0.0
    for a in legal:
        if probs[a] <= 0.0:
            continue
        cum += probs[a]
        if r < cum:
            return a
    return last_pos


def train_deep_cfr_leduc(
    cfg: LeducDeepCFRConfig,
    compiled: CompiledGame | None = None,
    eval_every: int = 10,
) -> LeducDeepCFRResult:
    """Run Deep CFR (arXiv:1811.00164) on Leduc Hold'em and evaluate exact exploitability."""
    torch.manual_seed(cfg.seed)
    rng = random.Random(cfg.seed)
    dev = torch.device(cfg.device)
    game = compiled if compiled is not None else compile_leduc(device=dev)

    adv_buffers = [
        ReservoirBuffer(cfg.buffer_capacity, leduc.LEDUC_FEATURE_DIM, leduc.NUM_ACTIONS, device=dev)
        for _ in range(2)
    ]
    strat_buffer = ReservoirBuffer(
        cfg.buffer_capacity, leduc.LEDUC_FEATURE_DIM, leduc.NUM_ACTIONS, device=dev
    )
    adv_nets = [
        LeducNet(leduc.LEDUC_FEATURE_DIM, leduc.NUM_ACTIONS, cfg.hidden_dim).to(dev)
        for _ in range(2)
    ]

    history: list[LeducEvalPoint] = []

    for it in range(1, cfg.iterations + 1):
        strat_cache = _build_strategy_cache(game, adv_nets)
        iter_w = float(it)
        adv_losses: list[float] = []

        for p in (0, 1):
            a_feats: list[list[float]] = []
            a_masks: list[list[bool]] = []
            a_targs: list[list[float]] = []
            s_feats: list[list[float]] = []
            s_masks: list[list[bool]] = []
            s_targs: list[list[float]] = []

            for _ in range(cfg.traversals_per_iter):
                _traverse_external(
                    _sample_deal(rng),
                    p,
                    strat_cache,
                    rng,
                    a_feats,
                    a_masks,
                    a_targs,
                    s_feats,
                    s_masks,
                    s_targs,
                )

            if a_feats:
                adv_buffers[p].add_batch(
                    torch.tensor(a_feats, dtype=torch.float32),
                    torch.tensor(a_masks, dtype=torch.bool),
                    torch.tensor(a_targs, dtype=torch.float32),
                    torch.full((len(a_feats),), iter_w, dtype=torch.float32),
                )
            if s_feats:
                strat_buffer.add_batch(
                    torch.tensor(s_feats, dtype=torch.float32),
                    torch.tensor(s_masks, dtype=torch.bool),
                    torch.tensor(s_targs, dtype=torch.float32),
                    torch.full((len(s_feats),), iter_w, dtype=torch.float32),
                )

            # Re-initialize advantage network from scratch per arXiv:1811.00164 Algorithm 1
            adv_nets[p] = LeducNet(
                leduc.LEDUC_FEATURE_DIM, leduc.NUM_ACTIONS, cfg.hidden_dim
            ).to(dev)
            loss_p = train_network(
                adv_nets[p],
                adv_buffers[p],
                steps=cfg.adv_train_steps,
                batch_size=cfg.batch_size,
                lr=cfg.lr,
                loss_mode="advantage",
                use_cuda_graph=cfg.use_cuda_graph,
            )
            adv_losses.append(loss_p)
            strat_cache = _build_strategy_cache(game, adv_nets)

        if it % eval_every == 0 or it == cfg.iterations:
            strat_net = LeducNet(
                leduc.LEDUC_FEATURE_DIM, leduc.NUM_ACTIONS, cfg.hidden_dim
            ).to(dev)
            train_network(
                strat_net,
                strat_buffer,
                steps=cfg.strat_train_steps,
                batch_size=cfg.batch_size,
                lr=cfg.lr,
                loss_mode="strategy",
                use_cuda_graph=cfg.use_cuda_graph,
            )
            strat_net.eval()
            with torch.no_grad():
                logits = strat_net(game.infoset_features)
                table = masked_softmax(logits, game.infoset_legal_mask)
            exp = compute_exploitability(game, table)
            history.append(
                LeducEvalPoint(
                    iteration=it,
                    exploitability=exp.exploitability,
                    adv_loss=sum(adv_losses) / 2.0,
                )
            )

    final_strat_net = LeducNet(
        leduc.LEDUC_FEATURE_DIM, leduc.NUM_ACTIONS, cfg.hidden_dim
    ).to(dev)
    train_network(
        final_strat_net,
        strat_buffer,
        steps=cfg.strat_train_steps,
        batch_size=cfg.batch_size,
        lr=cfg.lr,
        loss_mode="strategy",
        use_cuda_graph=cfg.use_cuda_graph,
    )
    final_strat_net.eval()
    with torch.no_grad():
        logits = final_strat_net(game.infoset_features)
        table = masked_softmax(logits, game.infoset_legal_mask)
    final_exp = compute_exploitability(game, table)
    return LeducDeepCFRResult(
        history=history,
        final_exploitability=final_exp.exploitability,
        final_game_value_p0=final_exp.game_value_p0,
    )
