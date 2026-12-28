"""Tests for RNaD training at tables of more than six players."""

from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import torch

from deepcfr.features import HAND_BOARD_OFFSET, LEGAL_ACTION_OFFSET, SEAT_OFFSET
from deepcfr.games.nlhe6max_state import FULL_RING_SEATS
from deepcfr.games.tables import deal_tables, sample_tables
from deepcfr.rnad import ActionSequenceTransformer, NLHERNaDConfig, train_rnad_nlhe
from deepcfr.rnad.nlhe_trainer import collect_batch, read_rnad_checkpoint
from deepcfr.rnad.transformer import (
    ACTION_TOKEN_DIM,
    FULL_RING_EXTRA_SEATS,
    PRIZE_FEAT_OFFSET,
    SIX_MAX_ACTION_TOKEN_DIM,
    SIX_MAX_STATE_FEAT_DIM,
    collate_sequences,
    encode_action_sequence,
)

CPU = torch.device("cpu")
FULL_RING = NLHERNaDConfig(
    rounds=1, hands_per_round=48, min_players=7, max_players=9, d_model=32, anchor_ema=0.5
)


@pytest.mark.parametrize("use_native", [False, True])
def test_rollouts_deal_every_full_ring_table_size(use_native: bool) -> None:
    net = ActionSequenceTransformer(d_model=32).eval()
    cfg = replace(FULL_RING, use_native=use_native)
    batch = collect_batch(net, net, np.random.default_rng(1), cfg, CPU)
    opens = batch.action_pad_mask.all(axis=1)
    features = torch.from_numpy(batch.state_feats[opens])
    six_seats = slice(SEAT_OFFSET - HAND_BOARD_OFFSET, LEGAL_ACTION_OFFSET - HAND_BOARD_OFFSET)
    extra_seats = slice(SIX_MAX_STATE_FEAT_DIM + FULL_RING_EXTRA_SEATS, PRIZE_FEAT_OFFSET)
    seats = torch.cat([features[:, six_seats], features[:, extra_seats]], dim=1)
    players = seats.reshape(-1, 9, 4)[:, :, 2].sum(dim=1)
    assert set(players.tolist()) == {7.0, 8.0, 9.0}


def _keep_older_inputs(saved: dict[str, Any], state_feats: int, action_token: int) -> None:
    """Reduce a checkpoint to what a run saved when the network read only so many inputs."""
    names = list(saved["state_dict"])
    card_dim = saved["state_dict"]["card_branch.fc2.weight"].shape[1]
    for name, columns in (
        ("state_proj.weight", card_dim + state_feats),
        ("action_proj.weight", action_token),
    ):
        moments = saved["opt_state_dict"]["state"][names.index(name)]
        kept = [(saved[key], name) for key in ("state_dict", "reg_state_dict", "ema_state_dict")]
        for tensors, key in [*kept, (moments, "exp_avg"), (moments, "exp_avg_sq")]:
            tensors[key] = tensors[key][:, :columns].clone()


def _six_max_outputs(net: ActionSequenceTransformer) -> tuple[torch.Tensor, torch.Tensor]:
    rng = np.random.default_rng(2)
    tables = sample_tables(rng, 20, players=(6, 6), stack_range_bb=(20.0, 200.0))
    hands = deal_tables(rng, tables)
    with torch.no_grad():
        return net(*collate_sequences([encode_action_sequence(st) for st in hands], CPU))


BEFORE_FULL_RING = (SIX_MAX_STATE_FEAT_DIM, SIX_MAX_ACTION_TOKEN_DIM)
BEFORE_PRIZES = (PRIZE_FEAT_OFFSET, ACTION_TOKEN_DIM)


@pytest.mark.parametrize("older_inputs", [BEFORE_FULL_RING, BEFORE_PRIZES])
def test_older_checkpoint_plays_the_same_and_trains_on_with_every_input(
    tmp_path: Path, older_inputs: tuple[int, int]
) -> None:
    trained = train_rnad_nlhe(replace(FULL_RING, out_dir=str(tmp_path)))
    path = tmp_path / "rnad_nlhe.pt"
    saved = torch.load(path, weights_only=False)
    _keep_older_inputs(saved, *older_inputs)
    torch.save(saved, path)

    payload, _ = read_rnad_checkpoint(path)
    loaded = ActionSequenceTransformer(d_model=32)
    loaded.load_state_dict(payload["ema_state_dict"])  # pyright: ignore[reportArgumentType]
    for got, want in zip(_six_max_outputs(loaded), _six_max_outputs(trained.net), strict=True):
        torch.testing.assert_close(got, want)
    assert not loaded.state_proj.weight[:, -FULL_RING_SEATS * 2 :].any()

    cfg = replace(FULL_RING, lr=1e-2, tournament_share=1.0, resume_from=str(path))
    resumed = train_rnad_nlhe(cfg)
    assert resumed.history[0].round_idx == 2
    assert resumed.net.state_proj.weight[:, -FULL_RING_SEATS * 2 :].abs().max() > 0
    assert resumed.net.action_proj.weight[:, SIX_MAX_ACTION_TOKEN_DIM:].abs().max() > 0


def test_six_max_checkpoint_whose_policies_share_weights_gains_zero_weights(tmp_path: Path) -> None:
    train_rnad_nlhe(replace(FULL_RING, out_dir=str(tmp_path)))
    path = tmp_path / "rnad_nlhe.pt"
    saved = torch.load(path, weights_only=False)
    _keep_older_inputs(saved, *BEFORE_FULL_RING)
    weights = saved["state_dict"]
    torch.save({"config": saved["config"], "state_dict": weights, "reg_state_dict": weights}, path)

    payload, _ = read_rnad_checkpoint(path)
    loaded = ActionSequenceTransformer(d_model=32)
    for policy in ("state_dict", "reg_state_dict"):
        loaded.load_state_dict(payload[policy])  # pyright: ignore[reportArgumentType]
        assert not loaded.action_proj.weight[:, SIX_MAX_ACTION_TOKEN_DIM:].any()
