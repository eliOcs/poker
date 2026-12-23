"""Tests for Regularized Nash Dynamics (RNaD) core targets and Leduc convergence."""

from __future__ import annotations

import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.rnad import (
    RNaDConfig,
    masked_log_softmax,
    neurd_policy_loss,
    neurd_target_logits,
    train_rnad_leduc,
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
