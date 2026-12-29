"""Which decisions the live engine answers by search instead of from the blueprint."""

from __future__ import annotations

import torch

from deepcfr.features import HAND_BOARD_OFFSET, SEAT_OFFSET
from deepcfr.games.nlhe6max_state import NUM_SEATS

from .transformer import FULL_RING_EXTRA_SEATS, PRIZE_FEAT_OFFSET, SIX_MAX_STATE_FEAT_DIM

_RIVER = 3
_SEAT_FEATS = 4
_FACE_VALUE_TOLERANCE = 0.1


def _players_in_hand(state_feats: torch.Tensor) -> torch.Tensor:
    first = SEAT_OFFSET - HAND_BOARD_OFFSET
    six_max = state_feats[:, first : first + NUM_SEATS * _SEAT_FEATS]
    extra = state_feats[:, SIX_MAX_STATE_FEAT_DIM + FULL_RING_EXTRA_SEATS : PRIZE_FEAT_OFFSET]
    seats = torch.cat([six_max, extra], dim=1).unflatten(1, (-1, _SEAT_FEATS))
    return seats[:, :, 2].sum(dim=1)


def answered_by_search(infosets: list[torch.Tensor]) -> torch.Tensor:
    """Tell which decisions `src/backend/deepcfr` solves, given what the network reads.

    It searches a street that two players started, or three on the river, but the first street
    only while chips are worth about their face value. It leaves three-way rivers with a player all-in to the blueprint, a
    rare case that counts as searched here.
    """
    card_ids, state_feats, action_tokens, action_pad_mask = infosets
    board_cards = (card_ids[:, 2:] < 52).sum(dim=1)
    street = (board_cards - 2).clamp(min=0)
    on_this_street = action_tokens[:, :, NUM_SEATS : NUM_SEATS + 4].argmax(-1) == street[:, None]
    is_fold = action_tokens[:, :, NUM_SEATS + 4] > 0.5
    folded_now = (is_fold & on_this_street & ~action_pad_mask).sum(dim=1)
    started = _players_in_hand(state_feats) + folded_now
    for_chips = state_feats[:, PRIZE_FEAT_OFFSET:].abs().amax(dim=1) < _FACE_VALUE_TOLERANCE
    return (for_chips | (street > 0)) & ((started <= 2) | ((street == _RIVER) & (started <= 3)))
