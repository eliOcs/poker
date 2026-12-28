"""Variable-length Action-Sequence Transformer for 2-9 player variable-stack NLHE."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import override

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from deepcfr.features import (
    HISTORY_OFFSET,
    NLHE_FEATURE_DIM,
    POSTFLOP_EXTRA_OFFSET,
    HandBoardCache,
    encode_states_batch,
    seat_features,
)
from deepcfr.games.abstraction import NUM_ACTIONS, LegalActionSet
from deepcfr.games.icm import prize_pressure
from deepcfr.games.nlhe6max_state import (
    FULL_RING_SEATS,
    NUM_SEATS,
    CallRecord,
    NLHEState,
    RaiseRecord,
)
from deepcfr.networks import CardEmbeddingBranch

MAX_ACTION_SEQ = 32
SIX_MAX_ACTION_TOKEN_DIM = 16
SIX_MAX_STATE_FEAT_DIM = (HISTORY_OFFSET - 7) + (NLHE_FEATURE_DIM - POSTFLOP_EXTRA_OFFSET)
FULL_RING_EXTRA_SEATS = FULL_RING_SEATS - NUM_SEATS
ACTION_TOKEN_DIM = SIX_MAX_ACTION_TOKEN_DIM + FULL_RING_EXTRA_SEATS
PRIZE_FEAT_OFFSET = SIX_MAX_STATE_FEAT_DIM + FULL_RING_EXTRA_SEATS * 5
STATE_FEAT_DIM = PRIZE_FEAT_OFFSET + FULL_RING_SEATS * 2


@dataclass(frozen=True, slots=True)
class EncodedSequence:
    card_ids: np.ndarray
    state_feats: np.ndarray
    action_tokens: np.ndarray
    action_pad_mask: np.ndarray


def encode_action_sequence(
    state: NLHEState, legal: LegalActionSet | None = None
) -> EncodedSequence:
    """Encode an NLHE infoset into canonical card IDs, table state, and exact action tokens."""
    legal_set = state.legal_actions() if legal is None else legal
    return encode_action_sequences_batch([state], [legal_set])[0]


def encode_action_sequences_batch(
    states: list[NLHEState],
    legals: list[LegalActionSet],
    *,
    hb_cache: HandBoardCache | None = None,
) -> list[EncodedSequence]:
    """Encode infosets together; a shared `hb_cache` reuses hand-board features across calls."""
    features = encode_states_batch(states, legals, hb_cache=hb_cache)
    return [_sequence_from_features(st, raw) for st, raw in zip(states, features, strict=True)]


def _full_ring_features(state: NLHEState) -> np.ndarray:
    """Describe the seats a six-seat table does not have: is the hero there, and who else is."""
    hero_position = np.zeros(FULL_RING_SEATS, dtype=np.float32)
    hero_position[(state.acting_seat - state.button) % state.num_seats] = 1.0
    seats = seat_features(state, state.acting_seat, float(state.big_blind))
    return np.concatenate([hero_position[NUM_SEATS:], seats[NUM_SEATS:].ravel()])


def _prize_features(state: NLHEState) -> np.ndarray:
    pressure = np.zeros((FULL_RING_SEATS, 2))
    if state.stakes is not None:
        at_table = prize_pressure(state.stakes)
        pressure[: state.num_seats] = np.roll(at_table, -state.acting_seat, axis=0)
    return pressure.ravel()


def _sequence_from_features(state: NLHEState, raw: np.ndarray) -> EncodedSequence:
    state_feats = np.concatenate(
        [
            raw[7:HISTORY_OFFSET],
            raw[POSTFLOP_EXTRA_OFFSET:],
            _full_ring_features(state),
            _prize_features(state),
        ]
    ).astype(np.float32)
    tokens = np.zeros((MAX_ACTION_SEQ, ACTION_TOKEN_DIM), dtype=np.float32)
    pad_mask = np.ones(MAX_ACTION_SEQ, dtype=np.bool_)
    hero, n = state.acting_seat, state.num_seats
    for idx, rec in enumerate(state.history[-MAX_ACTION_SEQ:]):
        pad_mask[idx] = False
        rel_seat = (rec.seat - hero) % n
        beyond_six_max = rel_seat - NUM_SEATS
        slot = rel_seat if beyond_six_max < 0 else SIX_MAX_ACTION_TOKEN_DIM + beyond_six_max
        tokens[idx, slot] = 1.0
        tokens[idx, NUM_SEATS + rec.street] = 1.0
        act = rec.action
        if isinstance(act, CallRecord | RaiseRecord):
            kind = 11 if isinstance(act, CallRecord) else (13 if act.is_all_in else 12)
            tokens[idx, kind] = 1.0
            tokens[idx, 14] = math.log1p(act.amount_bb) / 5.0
            tokens[idx, 15] = min(act.pot_ratio, 4.0) / 4.0
        else:
            tokens[idx, 10] = 1.0
    return EncodedSequence(raw[:7].astype(np.int64), state_feats, tokens, pad_mask)


def collate_sequences(
    batch: list[EncodedSequence], device: torch.device
) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
    """Stack encoded sequences into contiguous tensors on `device`."""
    to_t = torch.as_tensor
    return (
        to_t(np.stack([b.card_ids for b in batch]), dtype=torch.long, device=device),
        to_t(np.stack([b.state_feats for b in batch]), dtype=torch.float32, device=device),
        to_t(np.stack([b.action_tokens for b in batch]), dtype=torch.float32, device=device),
        to_t(np.stack([b.action_pad_mask for b in batch]), dtype=torch.bool, device=device),
    )


class ActionSequenceTransformer(nn.Module):
    """Actor-critic Transformer attending over variable-length 2-9 player action histories."""

    def __init__(
        self, *, d_model: int = 128, nhead: int = 4, num_layers: int = 2, card_embed_dim: int = 32
    ) -> None:
        super().__init__()
        self.card_branch = CardEmbeddingBranch(embed_dim=card_embed_dim)
        self.state_proj = nn.Linear(STATE_FEAT_DIM + card_embed_dim * 2, d_model)
        self.action_proj = nn.Linear(ACTION_TOKEN_DIM, d_model)
        self.pos_emb = nn.Parameter(torch.randn(1, MAX_ACTION_SEQ + 1, d_model) * 0.02)
        layer = nn.TransformerEncoderLayer(
            d_model, nhead, d_model * 2, 0.0, "gelu", batch_first=True, norm_first=True
        )
        self.encoder = nn.TransformerEncoder(layer, num_layers, enable_nested_tensor=False)
        self.out_norm = nn.LayerNorm(d_model)
        self.policy_head, self.value_head = nn.Linear(d_model, NUM_ACTIONS), nn.Linear(d_model, 1)
        for head in (self.policy_head, self.value_head):
            nn.init.zeros_(head.weight)
            nn.init.zeros_(head.bias)

    @override
    def forward(
        self,
        card_ids: torch.Tensor,
        state_feats: torch.Tensor,
        action_tokens: torch.Tensor,
        action_pad_mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        longest = int((~action_pad_mask).sum(dim=1).max())
        tokens, token_pad = action_tokens[:, :longest], action_pad_mask[:, :longest]
        card_h = self.card_branch(card_ids)
        cls_tok = F.gelu(self.state_proj(torch.cat([card_h, state_feats], dim=-1))).unsqueeze(1)
        seq = torch.cat([cls_tok, self.action_proj(tokens)], dim=1)
        seq = seq + self.pos_emb[:, : longest + 1]
        pad = F.pad(token_pad, (1, 0), value=False)
        out = self.out_norm(self.encoder(seq, src_key_padding_mask=pad)[:, 0, :])
        return self.policy_head(out), self.value_head(out).squeeze(-1)
