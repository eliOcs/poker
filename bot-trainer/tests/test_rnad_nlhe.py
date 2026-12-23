"""Tests for 2-6 player ActionSequenceTransformer and multi-player NLHE RNaD."""

from __future__ import annotations

import math
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import torch

from deepcfr.cli import main as cli_main
from deepcfr.games.cards import parse_card
from deepcfr.games.nlhe6max import apply_concrete_action, deal_hand
from deepcfr.games.nlhe6max_state import CallAction, ConcreteAction, FoldAction, RaiseAction
from deepcfr.rnad import (
    ActionSequenceTransformer,
    NLHERNaDConfig,
    collate_sequences,
    encode_action_sequence,
    neurd_policy_loss,
    train_rnad_nlhe,
    vtrace_regularized_returns,
)
from deepcfr.rnad.nlhe_trainer import collect_trajectories
from deepcfr.rnad.transformer import (
    ACTION_TOKEN_DIM,
    MAX_ACTION_SEQ,
    STATE_FEAT_DIM,
    EncodedSequence,
)


def _replay(open_to: int) -> tuple[EncodedSequence, EncodedSequence]:
    holes = [
        (parse_card(p[:2]), parse_card(p[3:]))
        for p in ("As Kd", "Qh Qc", "Js Ts", "9d 8d", "7c 6c", "5h 4h")
    ]
    board = (
        parse_card("Kc"),
        parse_card("7s"),
        parse_card("2d"),
        parse_card("3h"),
        parse_card("9c"),
    )
    st = deal_hand(button=0, stacks=[10_000] * 6, hole=holes, board=board)
    root_seq = encode_action_sequence(st)
    acts: tuple[ConcreteAction, ...] = (
        FoldAction(),
        RaiseAction(open_to),
        CallAction(),
        RaiseAction(10_000),
    )
    for act in acts:
        st = apply_concrete_action(st, act)
    return root_seq, encode_action_sequence(st)


def test_action_sequence_transformer_encodes_all_records_and_attends_to_sizing() -> None:
    root_seq, seq_small = _replay(250)
    _, seq_big = _replay(600)
    assert root_seq.state_feats.shape == (STATE_FEAT_DIM,)
    assert root_seq.action_tokens.shape == (MAX_ACTION_SEQ, ACTION_TOKEN_DIM)
    assert bool(root_seq.action_pad_mask.all()) and not any(seq_small.action_pad_mask[:4])
    assert seq_small.action_tokens[0, 10] == 1.0 and seq_small.action_tokens[1, 12] == 1.0
    assert seq_small.action_tokens[2, 11] == 1.0 and seq_small.action_tokens[3, 13] == 1.0
    assert seq_big.action_tokens[1, 14] > seq_small.action_tokens[1, 14]

    torch.manual_seed(7)
    net = ActionSequenceTransformer(d_model=32, nhead=4, num_layers=1, card_embed_dim=16)
    for head in (net.policy_head, net.value_head):
        torch.nn.init.normal_(head.weight, std=0.1)
    logits, values = net(*collate_sequences([root_seq, seq_small, seq_big], torch.device("cpu")))
    assert torch.isfinite(logits).all() and torch.isfinite(values).all()
    assert not torch.allclose(logits[1], logits[2], atol=1e-5)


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


def test_rnad_train_updates_policy_and_saves_loadable_checkpoint(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    base = NLHERNaDConfig(rounds=3, hands_per_round=10, d_model=32, anchor_every=1, eta=0.5)
    res, frozen = train_rnad_nlhe(base), train_rnad_nlhe(replace(base, anchor_every=10))
    assert res.checkpoint_path is None and len(res.history) == 3
    assert float(res.net.policy_head.weight.abs().max().item()) > 0.0
    assert not torch.allclose(res.net.policy_head.weight, frozen.net.policy_head.weight)

    hu = NLHERNaDConfig(hands_per_round=16, min_players=2, max_players=2, d_model=32, eta=1.0)
    rng, dev = np.random.default_rng(1), torch.device("cpu")
    trajs = collect_trajectories(res.net, ActionSequenceTransformer(d_model=32), rng, hu, dev)
    assert any(
        len(t) >= 2 and t[0].seq.action_pad_mask.all() and abs(t[0].reward) > 1e-6 for t in trajs
    )
    steps = [r for t in trajs for r in t]
    unacted = 0.5 * sum(
        len(t) == 1 and t[0].seq.action_pad_mask.all() and t[0].action_idx == 0 for t in trajs
    )
    opp_kl = sum(r.behav_log_p - r.reg_log_p for r in steps if not r.seq.action_pad_mask.all())
    assert sum(r.reward for r in steps) + unacted == pytest.approx(opp_kl, abs=1e-5)

    raw = "rnad-train --rounds 2 --hands-per-round 10 --d-model 32 --anchor-every 2 --device cpu"
    cli_main([str(x) for x in raw.split()] + ["--out-dir", str(tmp_path)])
    assert "[RNaD NLHE] round=  2" in capsys.readouterr().out
    ckpt = torch.load(tmp_path / "rnad_nlhe.pt", map_location="cpu", weights_only=False)
    loaded = ActionSequenceTransformer(d_model=32)
    loaded.load_state_dict(ckpt["state_dict"])
    logits, _ = loaded(*collate_sequences(list(_replay(250)), dev))
    assert float((logits.max(-1).values - logits.min(-1).values).max().item()) > 1e-6
