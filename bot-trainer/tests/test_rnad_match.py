"""Tests for native duplicate-deal matches between two policies."""

from pathlib import Path

import numpy as np
import pytest
import torch
from scripted_policies import AlwaysFold, AlwaysRaise, RaiseStrongFoldTrash

from deepcfr.cli import main as cli_main
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import ACT_CHECK_CALL, NUM_ACTIONS
from deepcfr.games.tables import TableBatch, sample_tables
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import load_policy, save_checkpoint
from deepcfr.rnad import (
    ActionSequenceTransformer,
    NLHERNaDConfig,
    RNaDEvalResult,
    blueprint_policy,
    play_match,
    rnad_policy,
    train_rnad_nlhe,
)

CPU = torch.device("cpu")


def _tables(players: int, deals: int, tournament_share: float = 0.0) -> TableBatch:
    return sample_tables(
        np.random.default_rng(3),
        deals,
        players=(players, players),
        stack_range_bb=(20.0, 200.0),
        tournament_share=tournament_share,
    )


def _match(
    hero: ActionSequenceTransformer, field: ActionSequenceTransformer, tables: TableBatch
) -> RNaDEvalResult:
    return play_match(rnad_policy(hero), rnad_policy(field), tables, seed=1, device=CPU)


@pytest.mark.parametrize(
    ("hero", "field", "players", "bb_per_100"),
    [
        # A folder facing constant raises pays both blinds, 1.5 BB, once per orbit.
        (AlwaysFold, AlwaysRaise, 2, -75.0),
        (AlwaysFold, AlwaysRaise, 6, -25.0),
        (AlwaysFold, AlwaysRaise, 9, -150.0 / 9),
        # A raiser facing constant folds wins 0.5 BB in the BB, 1 BB in the SB, 1.5 BB elsewhere.
        (AlwaysRaise, AlwaysFold, 2, 75.0),
        (AlwaysRaise, AlwaysFold, 3, 100.0),
        (AlwaysRaise, AlwaysFold, 9, 100.0 * (0.5 + 1.0 + 7 * 1.5) / 9),
    ],
)
def test_match_wins_or_loses_exactly_the_blinds(
    hero: type[AlwaysFold], field: type[AlwaysFold], players: int, bb_per_100: float
) -> None:
    result = _match(hero(d_model=32), field(d_model=32), _tables(players, 5))
    assert (result.deals, result.hands) == (5, 5 * players)
    assert (result.bb_per_100, result.ci95_bb_per_100) == pytest.approx((bb_per_100, 0.0), abs=1e-3)


def test_a_fixed_strategy_breaks_even_against_itself() -> None:
    raiser = AlwaysRaise(d_model=32)
    # Every copy of a deal has the same cards, so what one seat wins the others lose.
    assert _match(raiser, raiser, _tables(3, 20)).bb_per_100 == pytest.approx(0.0, abs=1e-3)


def test_selective_raising_beats_folding_in_tournaments() -> None:
    result = _match(RaiseStrongFoldTrash(d_model=32), AlwaysFold(d_model=32), _tables(9, 300, 1.0))
    assert result.bb_per_100 > result.ci95_bb_per_100 > 0.0


def _save_calling_blueprint(path: Path) -> Path:
    net = NLHEDeepCFRNet(NLHE_FEATURE_DIM, NUM_ACTIONS, 16, card_embed_dim=4, num_blocks=1)
    with torch.no_grad():
        net.head.bias[ACT_CHECK_CALL] = 60.0
    save_checkpoint(
        path,
        strategy_net=net,
        advantage_net=net,
        config=NLHETrainConfig(iterations=1),
        iteration=1,
    )
    return path


def test_rnad_match_cli_reports_scores_against_both_kinds_of_opponent(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    config = NLHERNaDConfig(rounds=1, hands_per_round=8, d_model=32, out_dir=str(tmp_path))
    trained = train_rnad_nlhe(config)
    blueprint = _save_calling_blueprint(tmp_path / "blueprint.pt")
    raw = "--min-players 3 --max-players 3 --deals 5 --seed 3 --device cpu"
    command = ["rnad-match", "--checkpoint", str(trained.checkpoint_path), *raw.split()]
    hero, tables = rnad_policy(trained.net.eval()), _tables(3, 5)
    for opponent, field in (
        (["--opponent", str(trained.checkpoint_path)], hero),
        (["--blueprint", str(blueprint)], blueprint_policy(load_policy(blueprint)[0])),
    ):
        cli_main([*command, *opponent])
        expected = play_match(hero, field, tables, seed=3, device=CPU)
        assert capsys.readouterr().out == (
            f"[RNaD Match] deals=5 | hands=15 | {expected.bb_per_100:+.2f} ± "
            f"{expected.ci95_bb_per_100:.2f} BB/100\n"
        )


@pytest.mark.parametrize("games", ["--max-players 9", "--tournament-share 0.5"])
def test_deep_cfr_blueprints_only_play_six_max_cash(games: str) -> None:
    raw = f"rnad-match --checkpoint x --blueprint y --device cpu {games}"
    with pytest.raises(ValueError, match="blueprints play cash games of 2 to 6 players"):
        cli_main(raw.split())
