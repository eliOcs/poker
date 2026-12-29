"""Regularized Nash Dynamics (RNaD) core losses, V-trace returns, and Leduc verifier."""

from __future__ import annotations

from dataclasses import dataclass

import torch

from deepcfr.gpu_cfr import CompiledGame, compile_leduc, compute_exploitability
from deepcfr.networks import LeducNet

_NEG_INF = -1e9
_MAX_IMPORTANCE = 50.0


@dataclass(frozen=True, slots=True)
class RNaDConfig:
    """Hyperparameters for Regularized Nash Dynamics (Perolat et al. 2022)."""

    outer_iters: int = 15
    inner_steps: int = 80
    fit_steps: int = 80
    eta: float = 0.50
    step_size: float = 0.08
    lr: float = 3e-3
    hidden_dim: int = 128
    logit_clip: float = 10.0
    adv_clip: float = 10.0
    seed: int = 42
    device: str = "cpu"


@dataclass(frozen=True, slots=True)
class RNaDLeducPoint:
    """Last-iterate Leduc exploitability after one outer RNaD anchor update."""

    outer_iter: int
    exploitability: float
    game_value_p0: float


@dataclass(frozen=True, slots=True)
class RNaDLeducResult:
    """Outcome of pure RNaD (last-iterate, reservoir-free) training on Leduc Hold'em."""

    history: list[RNaDLeducPoint]
    final_exploitability: float
    final_game_value_p0: float


def masked_log_softmax(logits: torch.Tensor, legal_mask: torch.Tensor) -> torch.Tensor:
    """Compute log-probabilities over legal actions (illegal actions get `-1e9`)."""
    masked = torch.where(legal_mask, logits, torch.full_like(logits, _NEG_INF))
    log_p = torch.log_softmax(masked, dim=-1)
    return torch.where(legal_mask, log_p, torch.full_like(log_p, _NEG_INF))


def _center_legal_logits(logits: torch.Tensor, legal_mask: torch.Tensor) -> torch.Tensor:
    """Shift legal logits to zero mean, the same policy; illegal actions get 0."""
    legal_f = legal_mask.to(logits.dtype)
    denom = legal_f.sum(dim=-1, keepdim=True).clamp(min=1.0)
    mean_l = (logits * legal_f).sum(dim=-1, keepdim=True) / denom
    return torch.where(legal_mask, logits - mean_l, torch.zeros_like(logits))


def neurd_target_logits(
    logits: torch.Tensor,
    legal_mask: torch.Tensor,
    advantages: torch.Tensor,
    *,
    step_size: float = 0.08,
    logit_clip: float = 10.0,
    adv_clip: float = 10.0,
) -> torch.Tensor:
    """Compute thresholded, zero-mean NeuRD target logits over legal actions."""
    with torch.no_grad():
        centered = _center_legal_logits(logits, legal_mask)
        adv = torch.clamp(advantages, min=-adv_clip, max=adv_clip)
        tgt = torch.clamp(centered + step_size * adv, min=-logit_clip, max=logit_clip)
        return torch.where(legal_mask, tgt, torch.zeros_like(tgt))


def neurd_policy_loss(
    logits: torch.Tensor,
    legal_mask: torch.Tensor,
    advantages: torch.Tensor,
    *,
    step_size: float = 0.08,
    logit_clip: float = 10.0,
    adv_clip: float = 10.0,
) -> torch.Tensor:
    """Proximal NeuRD MSE loss regressing centered legal logits onto thresholded targets."""
    target = neurd_target_logits(
        logits,
        legal_mask,
        advantages,
        step_size=step_size,
        logit_clip=logit_clip,
        adv_clip=adv_clip,
    )
    centered = _center_legal_logits(logits, legal_mask)
    diff = torch.where(legal_mask, centered - target, torch.zeros_like(logits))
    return 0.5 * (diff * diff).sum() / max(int(logits.shape[0]), 1)


def vtrace_regularized_returns(
    rewards: torch.Tensor,
    values: torch.Tensor,
    target_log_probs: torch.Tensor,
    behavior_log_probs: torch.Tensor,
    reg_log_probs: torch.Tensor,
    *,
    eta: float = 0.20,
    rho_bar: float = 1.0,
    c_bar: float = 1.0,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Compute exact per-player KL-regularized V-trace targets and advantages."""
    v_targets, advantages = vtrace_regularized_returns_batch(
        rewards.unsqueeze(0),
        values.unsqueeze(0),
        target_log_probs.unsqueeze(0),
        behavior_log_probs.unsqueeze(0),
        reg_log_probs.unsqueeze(0),
        torch.ones_like(values, dtype=torch.bool).unsqueeze(0),
        eta=eta,
        rho_bar=rho_bar,
        c_bar=c_bar,
    )
    return v_targets.squeeze(0), advantages.squeeze(0)


def _next_step(per_step: torch.Tensor) -> torch.Tensor:
    return torch.cat([per_step[:, 1:], torch.zeros_like(per_step[:, :1])], dim=1)


def vtrace_regularized_returns_batch(
    rewards: torch.Tensor,
    values: torch.Tensor,
    target_log_probs: torch.Tensor,
    behavior_log_probs: torch.Tensor,
    reg_log_probs: torch.Tensor,
    valid_mask: torch.Tensor,
    *,
    eta: float = 0.20,
    rho_bar: float = 1.0,
    c_bar: float = 1.0,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Compute V-trace targets and advantages of padded `[B, T]` trajectories; padding gets 0."""
    with torch.no_grad():
        reg_r = rewards - eta * (target_log_probs - reg_log_probs)
        ratio = torch.exp(torch.clamp(target_log_probs - behavior_log_probs, -20.0, 20.0))
        rho, c = torch.clamp(ratio, max=rho_bar), torch.clamp(ratio, max=c_bar)
        inv_behav = torch.clamp(torch.exp(-behavior_log_probs), max=_MAX_IMPORTANCE)
        val_next = _next_step(torch.where(valid_mask, values, 0.0))
        one_step = values + rho * (reg_r + val_next - values)
        v_targets, v_next = torch.zeros_like(values), values.new_zeros(values.shape[0])
        for t in range(int(values.shape[1]) - 1, -1, -1):
            v_s = one_step[:, t] + c[:, t] * (v_next - val_next[:, t])
            v_next = torch.where(valid_mask[:, t], v_s, 0.0)
            v_targets[:, t] = v_next
        advantages = (reg_r + _next_step(v_targets) - values) * inv_behav
        return v_targets, torch.where(valid_mask, advantages, 0.0)


def _strategy_from_logits(
    logits: torch.Tensor, game: CompiledGame
) -> tuple[torch.Tensor, torch.Tensor]:
    log_p = masked_log_softmax(logits, game.infoset_legal_mask)
    probs = torch.where(game.infoset_legal_mask, torch.exp(log_p), torch.zeros_like(log_p))
    return (
        probs[game.ia_to_infoset, game.ia_to_action],
        log_p[game.ia_to_infoset, game.ia_to_action],
    )


def _forward_reaches(
    game: CompiledGame, probs_ia: torch.Tensor
) -> tuple[torch.Tensor, torch.Tensor]:
    dev = game.device
    r0 = torch.zeros(game.num_nodes, dtype=torch.float32, device=dev)
    r1 = torch.zeros(game.num_nodes, dtype=torch.float32, device=dev)
    r0[0] = 1.0
    r1[0] = 1.0
    reaches = (r0, r1)
    for lvl in game.levels:
        if lvl.chance_src.numel() > 0:
            for r in reaches:
                r.index_copy_(0, lvl.chance_dst, r.index_select(0, lvl.chance_src))
        for edge_player, src, dst, ia in (
            (0, lvl.p0_src, lvl.p0_dst, lvl.p0_ia),
            (1, lvl.p1_src, lvl.p1_dst, lvl.p1_ia),
        ):
            if src.numel() == 0:
                continue
            s = probs_ia.index_select(0, ia)
            reaches[edge_player].index_copy_(0, dst, reaches[edge_player].index_select(0, src) * s)
            reaches[1 - edge_player].index_copy_(
                0, dst, reaches[1 - edge_player].index_select(0, src)
            )
    return r0, r1


def _regularized_advantages(
    game: CompiledGame,
    probs_ia: torch.Tensor,
    log_p_ia: torch.Tensor,
    reg_log_p_ia: torch.Tensor,
    eta: float,
) -> torch.Tensor:
    """Compute exact KL-regularized counterfactual advantages `[I, A]` in log-space."""
    r0, r1 = _forward_reaches(game, probs_ia)
    delta_ia = eta * (log_p_ia - reg_log_p_ia)
    adv_table = torch.zeros(
        (game.num_infosets, game.max_actions), dtype=torch.float32, device=game.device
    )
    for player in (0, 1):
        val = game.terminal_u0.clone() if player == 0 else -game.terminal_u0
        opp_reach = r1 if player == 0 else r0
        cfv_ia = torch.zeros(game.num_ia, dtype=torch.float32, device=game.device)
        cf_mass_ia = torch.zeros(game.num_ia, dtype=torch.float32, device=game.device)
        for lvl in reversed(game.levels):
            if lvl.chance_src.numel() > 0:
                val.index_add_(
                    0, lvl.chance_src, val.index_select(0, lvl.chance_dst) * lvl.chance_prob
                )
            for edge_player, src, dst, ia in (
                (0, lvl.p0_src, lvl.p0_dst, lvl.p0_ia),
                (1, lvl.p1_src, lvl.p1_dst, lvl.p1_ia),
            ):
                if src.numel() == 0:
                    continue
                sign = -1.0 if edge_player == player else 1.0
                edge_v = val.index_select(0, dst) + sign * delta_ia.index_select(0, ia)
                val.index_add_(0, src, edge_v * probs_ia.index_select(0, ia))
                if edge_player == player:
                    w = opp_reach.index_select(0, src) * game.node_chance_reach.index_select(0, src)
                    cfv_ia.index_add_(0, ia, w * edge_v)
                    cf_mass_ia.index_add_(0, ia, w)
        q_ia = cfv_ia / cf_mass_ia.clamp(min=1e-9)
        v_info = torch.zeros(game.num_infosets, dtype=torch.float32, device=game.device)
        v_info.index_add_(0, game.ia_to_infoset, probs_ia * q_ia)
        adv_ia = q_ia - v_info.index_select(0, game.ia_to_infoset)
        is_p = game.infoset_player.index_select(0, game.ia_to_infoset) == player
        adv_table[game.ia_to_infoset[is_p], game.ia_to_action[is_p]] = adv_ia[is_p]
    return adv_table


def train_rnad_leduc(cfg: RNaDConfig, *, compiled: CompiledGame | None = None) -> RNaDLeducResult:
    """Train a reservoir-free neural policy on Leduc Hold'em using exact RNaD."""
    torch.manual_seed(cfg.seed)
    dev = torch.device(cfg.device)
    game = compiled if compiled is not None else compile_leduc(dev)
    net = LeducNet(int(game.infoset_features.shape[1]), game.max_actions, cfg.hidden_dim).to(dev)
    opt = torch.optim.Adam(net.parameters(), lr=cfg.lr)
    _, reg_log_p_ia = _strategy_from_logits(
        torch.zeros((game.num_infosets, game.max_actions), device=dev), game
    )
    history: list[RNaDLeducPoint] = []
    for outer in range(1, cfg.outer_iters + 1):
        with torch.no_grad():
            cur_logits = net(game.infoset_features)
            for _ in range(cfg.inner_steps):
                probs_ia, log_p_ia = _strategy_from_logits(cur_logits, game)
                adv = _regularized_advantages(game, probs_ia, log_p_ia, reg_log_p_ia, cfg.eta)
                cur_logits = neurd_target_logits(
                    cur_logits,
                    game.infoset_legal_mask,
                    adv,
                    step_size=cfg.step_size,
                    logit_clip=cfg.logit_clip,
                    adv_clip=cfg.adv_clip,
                )
        for _ in range(cfg.fit_steps):
            logits = net(game.infoset_features)
            diff = torch.where(
                game.infoset_legal_mask, logits - cur_logits, torch.zeros_like(logits)
            )
            loss = 0.5 * (diff * diff).sum() / game.num_infosets
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
        with torch.no_grad():
            probs_ia, reg_log_p_ia = _strategy_from_logits(net(game.infoset_features), game)
            exp = compute_exploitability(game, probs_ia)
        history.append(RNaDLeducPoint(outer, exp.exploitability, exp.game_value_p0))
    last = history[-1]
    return RNaDLeducResult(history, last.exploitability, last.game_value_p0)
