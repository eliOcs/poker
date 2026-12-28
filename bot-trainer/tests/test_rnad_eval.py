"""Tests for RNaD checkpoint loading and 2-6 player duplicate-deal evaluation."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import fields, replace
from pathlib import Path
from typing import override

import numpy as np
import pytest
import torch
from scripted_policies import AlwaysFold, RaiseStrongFoldTrash

from deepcfr.cli import main as cli_main
from deepcfr.features import (
    HAND_BOARD_OFFSET,
    LEGAL_ACTION_OFFSET,
    SEAT_OFFSET,
)
from deepcfr.games.nlhe6max import sample_random_hands
from deepcfr.games.nlhe6max_state import NUM_SEATS
from deepcfr.rnad import (
    ActionSequenceTransformer,
    NLHERNaDConfig,
    RNaDEvalResult,
    collate_sequences,
    encode_action_sequence,
    eval_rnad_vs_pool,
    load_rnad_checkpoint,
    train_rnad_nlhe,
)
from deepcfr.scripted_opponents import OpponentPoolName

CPU = torch.device("cpu")
CONFIG = NLHERNaDConfig(rounds=1, hands_per_round=8, d_model=32)


class _RecordTablesAndFold(AlwaysFold):
    def __init__(self) -> None:
        super().__init__(d_model=32)
        self.seen: list[torch.Tensor] = []

    @override
    def forward(
        self,
        card_ids: torch.Tensor,
        state_feats: torch.Tensor,
        action_tokens: torch.Tensor,
        action_pad_mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        self.seen.append(state_feats)
        return super().forward(card_ids, state_feats, action_tokens, action_pad_mask)

    def _seats(self) -> torch.Tensor:
        seat_cols = slice(SEAT_OFFSET - HAND_BOARD_OFFSET, LEGAL_ACTION_OFFSET - HAND_BOARD_OFFSET)
        return torch.cat(self.seen)[:, seat_cols].reshape(-1, NUM_SEATS, 4)

    def live_by_offset(self) -> torch.Tensor:
        return self._seats()[:, :, 2]

    def hero_stacks_bb(self) -> torch.Tensor:
        return torch.expm1(5.0 * self._seats()[:, 0, 0])


@pytest.mark.parametrize(
    "config",
    [
        CONFIG,
        replace(CONFIG, d_model=48, nhead=8, num_layers=3),
        replace(CONFIG, anchor_ema=0.25),
    ],
)
def test_loaded_checkpoint_reproduces_trained_logits(
    tmp_path: Path, config: NLHERNaDConfig
) -> None:
    trained = train_rnad_nlhe(replace(config, out_dir=str(tmp_path)))
    assert trained.checkpoint_path is not None
    loaded = load_rnad_checkpoint(trained.checkpoint_path, CPU)
    assert not loaded.training
    hands = sample_random_hands(np.random.default_rng(3), 4)
    batch = collate_sequences([encode_action_sequence(st) for st in hands], CPU)
    with torch.no_grad():
        expected, actual = trained.net.eval()(*batch), loaded(*batch)
    assert float(expected[0].abs().max()) > 0.0
    assert torch.equal(actual[0], expected[0]) and torch.equal(actual[1], expected[1])


def test_checkpoint_saved_before_architecture_was_configurable_loads_with_defaults(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    saved_fields = [f.name for f in fields(CONFIG)]
    original_fields = saved_fields[: saved_fields.index("out_dir") + 1]
    monkeypatch.setattr(
        NLHERNaDConfig, "__getstate__", lambda cfg: [getattr(cfg, name) for name in original_fields]
    )
    path, weights = tmp_path / "old.pt", _weights()
    torch.save({"config": CONFIG, "state_dict": weights}, path)
    loaded = load_rnad_checkpoint(path, CPU).state_dict()
    assert loaded.keys() == weights.keys()
    assert all(torch.equal(loaded[key], weight) for key, weight in weights.items())
    resumed = train_rnad_nlhe(replace(CONFIG, resume_from=str(path)))
    assert [st.round_idx for st in resumed.history] == [CONFIG.rounds + 1]


def _weights() -> dict[str, torch.Tensor]:
    return ActionSequenceTransformer(d_model=32).state_dict()


@pytest.mark.parametrize(
    ("make_payload", "message"),
    [
        (lambda: [1, 2], "must be a mapping"),
        (lambda: {"config": Path("x")}, "not a readable"),
        (lambda: {"state_dict": _weights()}, "NLHERNaDConfig"),
        (lambda: {"config": {"d_model": 32}, "state_dict": _weights()}, "NLHERNaDConfig"),
        (lambda: {"config": replace(CONFIG, d_model=0), "state_dict": _weights()}, "d_model"),
        (lambda: {"config": replace(CONFIG, d_model=True), "state_dict": _weights()}, "d_model"),
        (lambda: {"config": CONFIG}, "missing its state_dict"),
        (lambda: {"config": CONFIG, "state_dict": {1: torch.zeros(1)}}, "missing its state_dict"),
        (lambda: {"config": CONFIG, "state_dict": {}}, "do not match"),
        (
            lambda: {"config": CONFIG, "state_dict": _weights(), "ema_state_dict": None},
            "missing its ema_state_dict",
        ),
        (lambda: {"config": replace(CONFIG, d_model=64), "state_dict": _weights()}, "do not match"),
        (lambda: {"config": replace(CONFIG, d_model=30), "state_dict": _weights()}, "divisible"),
        (lambda: {"config": replace(CONFIG, nhead=0), "state_dict": _weights()}, "nhead"),
        (lambda: {"config": replace(CONFIG, num_layers=3), "state_dict": _weights()}, "not match"),
        (
            lambda: {
                "config": CONFIG,
                "state_dict": _weights() | {"value_head.bias": torch.tensor([torch.nan])},
            },
            "non-finite",
        ),
    ],
)
def test_load_rejects_invalid_payload(
    tmp_path: Path, make_payload: Callable[[], object], message: str
) -> None:
    path = tmp_path / "bad.pt"
    torch.save(make_payload(), path)
    with pytest.raises(ValueError, match=message):
        load_rnad_checkpoint(path, CPU)


@pytest.mark.parametrize("content", [b"", b"not a checkpoint", b"PK\x03\x04truncated"])
def test_load_rejects_unreadable_file(tmp_path: Path, content: bytes) -> None:
    path = tmp_path / "corrupt.pt"
    path.write_bytes(content)
    with pytest.raises(ValueError, match="not a readable"):
        load_rnad_checkpoint(path, CPU)


@pytest.mark.parametrize(
    ("num_seats", "deals", "message"),
    [(1, 10, "num_seats"), (10, 10, "num_seats"), (2, 0, "deals")],
)
def test_eval_rejects_invalid_table(num_seats: int, deals: int, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        eval_rnad_vs_pool(ActionSequenceTransformer(d_model=32), num_seats=num_seats, deals=deals)


@pytest.mark.parametrize(
    ("num_seats", "pool", "deals", "bb_per_100", "ci95"),
    [
        # One orbit costs the folder both blinds: 1.5 BB over 6 hands.
        (6, "mixed", 1, -25.0, 0.0),
        (9, "mixed", 1, -150.0 / 9, 0.0),
        # Folding the SB loses 0.5 BB; the BB then folds to a raise (-1) or gets a walk (+0.5),
        # so the two deals average -0.75 and 0 BB.
        (2, "maniac", 2, -37.5, 73.5),
    ],
)
def test_always_fold_pays_each_blind_once_per_deal(
    num_seats: int, pool: OpponentPoolName, deals: int, bb_per_100: float, ci95: float
) -> None:
    result = eval_rnad_vs_pool(
        AlwaysFold(d_model=32), num_seats=num_seats, opponent_pool=pool, deals=deals, seed=4
    )
    assert result == RNaDEvalResult(
        deals=deals,
        hands=deals * num_seats,
        bb_per_100=pytest.approx(bb_per_100),
        ci95_bb_per_100=pytest.approx(ci95),
    )


@pytest.mark.parametrize(("num_seats", "pool", "deals"), [(2, "station", 600), (6, "mixed", 200)])
def test_raising_strong_hands_beats_always_folding_on_identical_deals(
    num_seats: int, pool: OpponentPoolName, deals: int
) -> None:
    selective, folder = (
        eval_rnad_vs_pool(
            policy(d_model=32), num_seats=num_seats, opponent_pool=pool, deals=deals, seed=2
        )
        for policy in (RaiseStrongFoldTrash, AlwaysFold)
    )
    worst_selective = selective.bb_per_100 - selective.ci95_bb_per_100
    best_folder = folder.bb_per_100 + folder.ci95_bb_per_100
    assert worst_selective > best_folder


def test_heads_up_evals_seat_both_players_anywhere_on_a_six_seat_table() -> None:
    net = _RecordTablesAndFold()
    eval_rnad_vs_pool(net, num_seats=2, deals=60)
    live = net.live_by_offset()
    assert (live.sum(dim=1) == 2).all() and live.any(dim=0).all()


def test_evals_deal_stacks_inside_the_requested_range() -> None:
    net = _RecordTablesAndFold()
    eval_rnad_vs_pool(net, num_seats=2, deals=30, stack_range_bb=(4.0, 6.0))
    hero_stack_bb = net.hero_stacks_bb()
    # Heads-up, the hero has already posted a blind of up to 1 BB.
    assert hero_stack_bb.min() >= 3.0 and hero_stack_bb.max() <= 5.5


def test_rnad_eval_cli_reports_checkpoint_score(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    checkpoint = train_rnad_nlhe(replace(CONFIG, out_dir=str(tmp_path))).checkpoint_path
    assert checkpoint is not None
    raw = "--seats 3 --opponents station --deals 4 --max-stack-bb 25 --seed 5 --device cpu"
    cli_main(["rnad-eval", "--checkpoint", checkpoint, *raw.split()])
    expected = eval_rnad_vs_pool(
        load_rnad_checkpoint(checkpoint, CPU),
        num_seats=3,
        opponent_pool="station",
        deals=4,
        stack_range_bb=(20.0, 25.0),
        seed=5,
    )
    assert capsys.readouterr().out == (
        "[RNaD Eval] seats=3 | opponents=station | deals=4 | hands=12 | "
        f"{expected.bb_per_100:+.2f} ± {expected.ci95_bb_per_100:.2f} BB/100\n"
    )
