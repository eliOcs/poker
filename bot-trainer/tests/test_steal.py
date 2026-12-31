"""Tests for measuring what a small-blind steal gains."""

from __future__ import annotations

from pathlib import Path

import pytest
import torch

from deepcfr.arena import EngineChoice
from deepcfr.cli import main
from deepcfr.export import export_policy_dcp
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import ACT_FOLD, NUM_ACTIONS
from deepcfr.games.nlhe6max_state import CALL_ACTION, FOLD_ACTION, NLHEState
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.nlhe_train_config import NLHETrainConfig
from deepcfr.policy import save_checkpoint
from deepcfr.steal import Steal, measure_steal

ACE = 12


class _AcesMatter:
    """The big blind plays any ace, and the small blind folds nothing but a pair of them."""

    def query_strategy(self, state: NLHEState) -> list[EngineChoice]:
        aces = sum(card // 4 == ACE for card in state.hole[state.acting_seat])
        if state.current_bet > state.big_blind:
            folds = aces == 0
        else:
            folds = state.acting_seat != state.sb_seat or aces == 2
        return [EngineChoice(FOLD_ACTION if folds else CALL_ACTION, p=1.0)]


@pytest.mark.parametrize("players", [3, 9])
def test_counts_only_hands_the_small_blind_folds_and_the_cards_they_remove(players: int) -> None:
    steal = measure_steal(
        _AcesMatter(), players=players, raise_bb=6.5, stack_bb=100.0, deals=300_000, seed=1
    )

    no_ace_when_two_are_gone = (48 * 47) / (50 * 49)
    assert steal.big_blind_folds == pytest.approx(no_ace_when_two_are_gone, abs=0.03)
    assert steal.ci95 < 0.03
    assert steal.chance == pytest.approx(6 / 1326, rel=0.1)


def test_a_steal_to_six_and_a_half_blinds_breaks_even_at_four_folds_in_five() -> None:
    def steal(big_blind_folds: float) -> Steal:
        return Steal(big_blind_folds, ci95=0.0, chance=0.09, players=9, raise_bb=6.5)

    assert steal(0.8).gain_bb == pytest.approx(0.0)
    assert steal(1.0).gain_bb == pytest.approx(1.5)
    assert steal(1.0).gain_bb_per_100 == pytest.approx(1.5)


def test_always_folding_node_engine_loses_every_blind(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=32, card_embed_dim=8, num_blocks=1
    )
    with torch.no_grad():
        net.head.weight.zero_()
        net.head.bias.zero_()
        net.head.bias[ACT_FOLD] = 20.0
    save_checkpoint(
        tmp_path / "fold.pt",
        strategy_net=net,
        advantage_net=net,
        config=NLHETrainConfig(iterations=1),
        iteration=1,
    )
    blueprint = export_policy_dcp(tmp_path / "fold.pt", tmp_path / "fold.dcp")

    main(["steal-check", "--blueprint", str(blueprint), "--players", "3", "--deals", "1"])

    assert capsys.readouterr().out == (
        "The big blind folds 100.0% +/- 0.0%. Raising to 6.5 BB instead of folding wins at least "
        "+1.50 BB, or +50.00 BB/100 over all hands\n"
    )
