"""Tests for Regularized Nash Dynamics (RNaD) core targets and Leduc convergence."""

from __future__ import annotations

import math

import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.rnad import (
    RNaDConfig,
    masked_log_softmax,
    neurd_policy_loss,
    neurd_target_logits,
    train_rnad_leduc,
    vtrace_regularized_returns,
    vtrace_regularized_returns_batch,
)


def test_masked_log_softmax_and_neurd_target_bounds() -> None:
    logits = torch.tensor([[3.0, 0.0, -3.0]])
    legal = torch.tensor([[True, True, False]])
    log_p = masked_log_softmax(logits, legal)
    probs = torch.exp(log_p)
    assert probs[0, 2].item() == 0.0
    assert probs[0, :2].sum().item() == pytest.approx(1.0, abs=1e-6)

    # Centered legal logits are [+1.5, -1.5]; with step_size=0.5 and logit_clip=2.0:
    # action 0 clamps at +2.0, action 1 lands at -0.5, illegal action 2 gets 0.
    adv = torch.tensor([[5.0, 2.0, 99.0]])
    tgt = neurd_target_logits(logits, legal, adv, step_size=0.5, logit_clip=2.0, adv_clip=10.0)
    assert tgt[0, 0].item() == pytest.approx(2.0, abs=1e-6)
    assert tgt[0, 1].item() == pytest.approx(-0.5, abs=1e-6)
    assert tgt[0, 2].item() == 0.0


def _policy_loss_and_grad(
    logits: list[float], advantages: list[float], adv_clip: float = 10.0
) -> tuple[float, list[float]]:
    row = torch.tensor([logits], requires_grad=True)
    legal = torch.tensor([[True, True, False]])
    loss = neurd_policy_loss(
        row, legal, torch.tensor([advantages]), step_size=0.5, adv_clip=adv_clip
    )
    (grad,) = torch.autograd.grad(loss, row)
    return loss.item(), grad[0].tolist()


@pytest.mark.parametrize("shift", [0.0, 50.0, -3.0])
def test_neurd_policy_loss_ignores_a_constant_shift_of_legal_logits(shift: float) -> None:
    logits = [1.5 + shift, -1.5 + shift, 7.0]
    assert _policy_loss_and_grad(logits, [0.0, 0.0, 0.0]) == (0.0, [0.0, 0.0, 0.0])
    loss, grad = _policy_loss_and_grad(logits, [2.0, -2.0, 99.0])
    assert loss == pytest.approx(1.0)
    assert grad == pytest.approx([-1.0, 1.0, 0.0])


@pytest.mark.parametrize(("adv_clip", "step"), [(10.0, 5.0), (100.0, 8.0)])
def test_neurd_policy_loss_clips_advantages_at_adv_clip(adv_clip: float, step: float) -> None:
    loss, grad = _policy_loss_and_grad([0.0, 0.0, 0.0], [16.0, -16.0, 0.0], adv_clip)
    assert loss == pytest.approx(step**2)
    assert grad == pytest.approx([-step, step, 0.0])


def test_rnad_leduc_last_iterate_converges_without_reservoirs(
    capsys: pytest.CaptureFixture[str],
) -> None:
    cfg = RNaDConfig(
        outer_iters=14,
        inner_steps=80,
        fit_steps=80,
        eta=0.50,
        step_size=0.08,
        lr=3e-3,
        hidden_dim=128,
        seed=7,
    )
    res = train_rnad_leduc(cfg)
    assert len(res.history) == 14
    assert res.final_exploitability < 0.09
    assert abs(res.final_game_value_p0 - (-0.0856)) < 0.02

    cli_main(
        [
            "rnad-verify",
            "--outer-iters",
            "2",
            "--inner-steps",
            "5",
            "--hidden",
            "32",
            "--device",
            "cpu",
        ]
    )
    out = capsys.readouterr().out
    assert "[RNaD Leduc] outer= 2" in out


def test_batched_vtrace_matches_each_trajectory_and_ignores_padding() -> None:
    lengths = [1, 5, 3, 1, 4]
    gen = torch.Generator().manual_seed(11)
    valid = torch.arange(6) < torch.tensor(lengths).unsqueeze(1)
    rewards, values = (torch.randn((5, 6), generator=gen) * 4.0 for _ in range(2))
    log_probs = [torch.log(torch.rand((5, 6), generator=gen)) for _ in range(3)]
    columns = [torch.where(valid, x, torch.nan) for x in (rewards, values, *log_probs)]
    options = {"eta": 0.3, "rho_bar": 0.9, "c_bar": 0.8}
    targets, advantages = vtrace_regularized_returns_batch(*columns, valid, **options)
    for row, n in enumerate(lengths):
        expected = vtrace_regularized_returns(*(x[row, :n] for x in columns), **options)
        for actual, want in zip((targets[row], advantages[row]), expected, strict=True):
            torch.testing.assert_close(actual[:n], want, rtol=0.0, atol=1e-6)
            assert not actual[n:].any()


@pytest.mark.parametrize(("behavior", "weight"), [(0.03, 1 / 0.03), (0.001, 50.0)])
def test_rare_actions_are_weighted_up_to_fifty_times(behavior: float, weight: float) -> None:
    reward, value, log_p = torch.tensor([3.0]), torch.tensor([1.0]), torch.zeros(1)
    behavior_log_p = torch.log(torch.tensor([behavior]))
    advantages = vtrace_regularized_returns(reward, value, log_p, behavior_log_p, log_p)[1]
    assert advantages.item() == pytest.approx(2.0 * weight)


def test_vtrace_regularized_returns_and_neurd_policy_loss_exact_values() -> None:
    rewards, values = torch.tensor([0.0, 4.0]), torch.tensor([1.0, 2.0])
    t_lp, b_lp, r_lp = (torch.log(torch.tensor(p)) for p in ([0.5, 0.8], [0.25, 0.8], [0.5, 0.4]))
    v_tgt, adv = vtrace_regularized_returns(rewards, values, t_lp, b_lp, r_lp, eta=0.5)
    r1 = 4.0 - 0.5 * math.log(2.0)
    assert v_tgt.tolist() == pytest.approx([r1, r1], abs=1e-5)
    assert adv.tolist() == pytest.approx([(r1 - 1.0) / 0.25, (r1 - 2.0) / 0.8], abs=1e-5)

    logits = torch.tensor([[0.2, -0.2, 5.0]], requires_grad=True)
    neurd_policy_loss(
        logits, torch.tensor([[True, True, False]]), torch.tensor([[1.0, -1.0, 0.0]]), step_size=0.5
    ).backward()
    assert logits.grad is not None and logits.grad[0, 0].item() < 0.0 < logits.grad[0, 1].item()
    assert logits.grad[0, 2].item() == 0.0
