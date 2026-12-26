"""Tests for differentiable continuous bet-size optimization over PBS CFV networks."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.pbs import (
    FLOP_COMBOS,
    TURN_COMBOS,
    CompactTurnCFVNet,
    eval_continuous_bet_objective,
    export_flop_cfv_bin,
    export_turn_cfv_bin,
    extract_flop_board_features,
    extract_turn_board_features,
    optimize_continuous_bet_size,
    solve_with_continuous_sizing,
)


def _overbet_friendly_net() -> CompactTurnCFVNet:
    """Deterministic net where p0 holds a +0.20 edge everywhere -> larger bet strictly increases EV."""
    net = CompactTurnCFVNet(hidden_dim=16).eval()
    with torch.no_grad():
        for p in net.parameters():
            p.zero_()
        net.head.bias[:64].fill_(0.20)
        net.head.bias[64:].fill_(-0.20)
    return net


def _polarized_edge_net(emb_dim: int = 0) -> CompactTurnCFVNet:
    """Deterministic net where p0 has +0.35 on upper half of clusters and -0.10 on lower half."""
    net = CompactTurnCFVNet(hidden_dim=16, emb_dim=emb_dim).eval()
    with torch.no_grad():
        for p in net.parameters():
            p.zero_()
        net.head.bias[:32].fill_(-0.10)
        net.head.bias[32:64].fill_(0.35)
        net.head.bias[64:96].fill_(0.10)
        net.head.bias[96:128].fill_(-0.35)
        if emb_dim > 0:  # p0 gains by blocking the strongest tier
            net.head_w.bias[emb_dim + 1] = 2.0
    return net


def test_continuous_bet_autograd_gradient_and_optimum() -> None:
    net = _overbet_friendly_net()
    b4 = np.array([0, 17, 34, 49], dtype=np.int32)
    bf, cl = extract_turn_board_features(b4)
    bf_t, cl_t = torch.from_numpy(bf), torch.from_numpy(cl.astype(np.int64))
    uni = torch.full((TURN_COMBOS,), 1.0 / TURN_COMBOS)

    # Verify non-zero exact autograd gradient through leaf_net + smooth defense.
    fracs = torch.tensor([0.3, 0.9], dtype=torch.float32, requires_grad=True)
    scores = eval_continuous_bet_objective(fracs, bf_t, cl_t, 4.0, uni, uni, net, live_cards=48)
    scores.sum().backward()
    assert fracs.grad is not None and bool(torch.all(torch.isfinite(fracs.grad)))
    assert float(fracs.grad[0]) > 0.0  # larger bet increases p0 EV when p0 has +0.20 edge

    # Optimizer moves strictly above 0.25 start into the optimal fold-inducing region (>= 0.70).
    res = optimize_continuous_bet_size(
        bf_t, cl_t, 4.0, uni, uni, net, live_cards=48, restarts=(0.25,), steps=30, lr=0.2
    )
    assert res.best_frac >= 0.70
    assert res.best_objective > float(scores[0].item()) + 0.05
    assert len(res.candidate_fracs) == 1 and len(res.candidate_scores) == 1

    # Actor=1 (IP) path + tiny SPR (< min_frac) early return + validation errors.
    res_ip = optimize_continuous_bet_size(
        bf_t, cl_t, 4.0, uni, uni, net, live_cards=48, actor=1, restarts=(0.5,), steps=4
    )
    assert 0.15 <= res_ip.best_frac <= 2.5
    tiny = optimize_continuous_bet_size(bf_t, cl_t, 0.15, uni, uni, net, live_cards=48, steps=4)
    assert tiny.best_frac == pytest.approx(0.5 * 0.84 * 0.15, abs=1e-5)

    with pytest.raises(ValueError, match="Invalid continuous"):
        optimize_continuous_bet_size(bf_t, cl_t, 0.0, uni, uni, net, live_cards=48)

    # Range-dependent leaf_net must re-evaluate on the FINAL calling range (not stale init).
    c_lo, c_hi = int(cl_t.min().item()), int(cl_t.max().item())
    r_net = CompactTurnCFVNet(hidden_dim=16).eval()
    with torch.no_grad():
        for p in r_net.parameters():
            p.zero_()
        r_net.range_fc.weight[0, 64 + c_hi] = 1.0
        r_net.head.weight[:64, 0], r_net.head.weight[64:, 0] = 0.30, -0.30
        r_net.head.bias[64 + c_lo], r_net.head.bias[64 + c_hi] = -1.5, 0.4
    r1_two = torch.zeros(TURN_COMBOS)
    r1_two[cl_t == c_lo] = 0.5 / float((cl_t == c_lo).sum())
    r1_two[cl_t == c_hi] = 0.5 / float((cl_t == c_hi).sum())
    with torch.no_grad():
        ev_1 = float(
            eval_continuous_bet_objective(
                torch.tensor([1.0]),
                bf_t,
                cl_t,
                4.0,
                uni,
                r1_two,
                r_net,
                live_cards=48,
                temp=0.01,
                br_steps=1,
            )[0]
        )
    # Final m1[c_hi]=1.0 -> zero-sum v0=+0.10 -> EV = 0.5*0.5 + 0.5*3.0*0.10 = 0.40 (stale=0.175).
    assert ev_1 == pytest.approx(0.40, abs=0.03)


@pytest.mark.parametrize("emb_dim", [0, 4])
def test_solve_with_continuous_sizing_flop_turn_and_cli(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], emb_dim: int
) -> None:
    net = _polarized_edge_net(emb_dim)
    b3 = np.array([2, 19, 37], dtype=np.int32)
    b4 = np.array([2, 19, 37, 48], dtype=np.int32)
    r_f = torch.full((FLOP_COMBOS,), 1.0 / FLOP_COMBOS)
    r_t = torch.full((TURN_COMBOS,), 1.0 / TURN_COMBOS)

    sol_f = solve_with_continuous_sizing(
        b3, 6.0, r_f, r_f, net, base_bet_fractions=(0.25,), iters=24, opt_steps=15
    )
    assert 0.15 <= sol_f.optimal_bet_frac <= 2.5
    assert sol_f.ev_gain_pot == pytest.approx(sol_f.expanded_ev_p0 - sol_f.base_ev_p0, abs=1e-6)
    assert len(sol_f.expanded_result.tree.nodes) > len(sol_f.base_result.tree.nodes)

    sol_t = solve_with_continuous_sizing(
        b4, 6.0, r_t, r_t, net, base_bet_fractions=(0.25,), iters=24, opt_steps=15
    )
    assert 0.15 <= sol_t.optimal_bet_frac <= 2.5
    assert sol_t.ev_gain_pot == pytest.approx(sol_t.expanded_ev_p0 - sol_t.base_ev_p0, abs=1e-6)

    with pytest.raises(ValueError, match="Expected 3-card flop or 4-card turn"):
        solve_with_continuous_sizing(np.array([0, 1]), 4.0, r_f, r_f, net)

    # Both the subgame solves and the bet-size search value leaves with the per-combo head.
    v1 = solve_with_continuous_sizing(
        b4, 6.0, r_t, r_t, _polarized_edge_net(), base_bet_fractions=(0.25,), iters=24, opt_steps=15
    )
    same_cfv = torch.allclose(sol_t.base_result.cfv_p0, v1.base_result.cfv_p0, atol=1e-5)
    assert same_cfv == (emb_dim == 0)
    assert (abs(sol_t.optimal_bet_frac - v1.optimal_bet_frac) < 1e-4) == (emb_dim == 0)

    # CLI verification on both flop and turn nets
    f_bin = export_flop_cfv_bin(net, tmp_path / "f.bin")
    t_bin = export_turn_cfv_bin(net, tmp_path / "t.bin")
    cli_main(
        f"continuous-sizing-verify --net {f_bin} --street flop --samples 2 --iters 8 --opt-steps 5 --device cpu".split()
    )
    assert "[Continuous Sizing flop]" in capsys.readouterr().out
    cli_main(
        f"continuous-sizing-verify --net {t_bin} --street turn --samples 2 --iters 8 --opt-steps 5 --device cpu".split()
    )
    assert "[Continuous Sizing turn]" in capsys.readouterr().out
    assert extract_flop_board_features(b3)[0].shape == (8,)
