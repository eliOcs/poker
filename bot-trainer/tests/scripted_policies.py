"""Networks that play fixed strategies, for tests whose results can be worked out by hand."""

from typing import override

import torch

from deepcfr.rnad import ActionSequenceTransformer

FOLD_ELSE_CHECK = torch.tensor([60.0, 30.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0])
RAISE_ELSE_CALL = torch.tensor([0.0, 30.0, 60.0, 60.0, 60.0, 90.0, 60.0, 75.0])


class AlwaysFold(ActionSequenceTransformer):
    def _raises(self, card_ids: torch.Tensor) -> torch.Tensor:
        return torch.zeros(card_ids.shape[0], dtype=torch.bool)

    @override
    def forward(
        self,
        card_ids: torch.Tensor,
        state_feats: torch.Tensor,
        action_tokens: torch.Tensor,
        action_pad_mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        raises = self._raises(card_ids).unsqueeze(1)
        logits = torch.where(raises, RAISE_ELSE_CALL, FOLD_ELSE_CHECK)
        return logits, torch.zeros(card_ids.shape[0])


class RaiseStrongFoldTrash(AlwaysFold):
    @override
    def _raises(self, card_ids: torch.Tensor) -> torch.Tensor:
        first, second = card_ids[:, 0] // 4, card_ids[:, 1] // 4
        nines_or_better = (first == second) & (first >= 7)
        both_queens_or_better = (first >= 10) & (second >= 10)
        return nines_or_better | both_queens_or_better


class AlwaysRaise(AlwaysFold):
    @override
    def _raises(self, card_ids: torch.Tensor) -> torch.Tensor:
        return torch.ones(card_ids.shape[0], dtype=torch.bool)
