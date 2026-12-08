"""Behavioral tests for scripted opponents, duplicate 6-max evaluation, LBR, and off-tree play."""

from __future__ import annotations

import math
from typing import cast

import numpy as np
import pytest
import torch

from deepcfr.evaluator import (
    BatchPolicy,
    NeuralAgent,
    evaluate_agents_head_to_head,
    evaluate_duplicate_6max,
    evaluate_multiway_lbr_probe,
    sample_abstract_actions,
    sample_from_probs,
)
from deepcfr.features import NLHE_FEATURE_DIM
from deepcfr.games.abstraction import (
    ACT_ALL_IN,
    ACT_CHECK_CALL,
    ACT_FOLD,
    ACT_RAISE_LARGE,
    NUM_ACTIONS,
    AbstractActionId,
)
from deepcfr.games.cards import CardId, parse_card
from deepcfr.games.nlhe6max import (
    apply_abstract_action,
    apply_concrete_action,
    deal_hand,
    sample_random_hands,
)
from deepcfr.games.nlhe6max_state import (
    CALL_ACTION,
    FOLD_ACTION,
    ConcreteAction,
    NLHEState,
    RaiseAction,
)
from deepcfr.networks import NLHEDeepCFRNet
from deepcfr.offtree_eval import (
    ConcreteScriptedAgent,
    NeuralConcreteAgent,
    OffTreeStyle,
    evaluate_concrete_h2h,
    parse_offtree_pool_name,
)
from deepcfr.policy import DeepCFRPolicy
from deepcfr.scripted_opponents import (
    ArchetypeStyle,
    OpponentPoolName,
    ScriptedAgent,
    opponent_styles_for,
    parse_opponent_pool_name,
    postflop_heuristic_strength,
)


def _tiny_policy(
    *, dominant_action: AbstractActionId | None = None, bias_value: float = 0.0
) -> DeepCFRPolicy:
    torch.manual_seed(11)
    net = NLHEDeepCFRNet(
        NLHE_FEATURE_DIM, NUM_ACTIONS, hidden_dim=32, card_embed_dim=8, num_blocks=1
    )
    if dominant_action is not None:
        with torch.no_grad():
            net.head.weight.zero_()
            net.head.bias.zero_()
            net.head.bias[dominant_action] = bias_value
    return DeepCFRPolicy(net, device="cpu", mode="strategy")


def _cards(*names: str) -> list[CardId]:
    return [parse_card(n) for n in names]


def _make_hand(hero_seat: int, hero_cards: tuple[str, str], board_names: list[str]) -> NLHEState:
    used = set(_cards(*hero_cards, *board_names))
    rem = [c for c in range(52) if c not in used]
    hole: list[tuple[CardId, CardId]] = []
    idx = 0
    for s in range(6):
        if s == hero_seat:
            hole.append((parse_card(hero_cards[0]), parse_card(hero_cards[1])))
        else:
            hole.append((rem[idx], rem[idx + 1]))
            idx += 2
    return deal_hand(
        button=0,
        stacks=[10000] * 6,
        hole=hole,
        board=_cards(*board_names),
    )


def _preflop_facing_3bet(hero_cards: tuple[str, str]) -> NLHEState:
    st = _make_hand(3, hero_cards, ["2c", "7d", "Jc", "4s", "8h"])
    apply_concrete_action(st, RaiseAction(to=300), in_place=True)
    apply_concrete_action(st, RaiseAction(to=900), in_place=True)
    for _ in range(4):
        apply_concrete_action(st, FOLD_ACTION, in_place=True)
    return st


def test_pool_parsing_and_probability_sampling_validation() -> None:
    assert parse_opponent_pool_name("mixed") == "mixed"
    assert parse_opponent_pool_name("tag_rec") == "tag_rec"
    with pytest.raises(ValueError, match="Unknown opponent archetype"):
        parse_opponent_pool_name("shark")

    assert parse_offtree_pool_name("home_game_mix") == "home_game_mix"
    assert parse_offtree_pool_name("limp_trapper") == "limp_trapper"
    with pytest.raises(ValueError, match="Unknown off-tree opponent pool"):
        parse_offtree_pool_name("gto_wizard")

    rng = np.random.default_rng(3)
    det = np.zeros((2, NUM_ACTIONS), dtype=np.float64)
    det[0, ACT_CHECK_CALL] = 1.0
    det[1, ACT_ALL_IN] = 1.0
    assert sample_abstract_actions(det, rng) == [ACT_CHECK_CALL, ACT_ALL_IN]

    for bad, pattern in [
        (np.array([0.5, 0.5]), "non-empty 2D"),
        (np.zeros((2, 0)), "non-empty 2D"),
        (np.array([[0.5, -0.1]]), "negative or non-finite"),
        (np.array([[float("nan"), 1.0]]), "negative or non-finite"),
        (np.array([[0.0, 0.0]]), "non-positive row sum"),
    ]:
        with pytest.raises(ValueError, match=pattern):
            sample_from_probs(bad, rng)

    with pytest.raises(ValueError, match=f"\\(N, {NUM_ACTIONS}\\)"):
        sample_abstract_actions(np.array([[0.5, 0.5]]), rng)


def test_scripted_opponents_strength_and_decision_lines() -> None:
    overpair = _make_hand(1, ("Ah", "Ad"), ["Kc", "7d", "2s", "4c", "9h"])
    for _ in range(6):
        apply_concrete_action(overpair, CALL_ACTION, in_place=True)
    assert postflop_heuristic_strength(overpair, 1) == pytest.approx(0.72)

    flush_draw = _make_hand(1, ("Ah", "Kh"), ["7h", "2h", "Qc", "4s", "9d"])
    no_draw = _make_hand(1, ("As", "Ks"), ["7h", "2h", "Qc", "4s", "9d"])
    for st in (flush_draw, no_draw):
        for _ in range(6):
            apply_concrete_action(st, CALL_ACTION, in_place=True)
    assert postflop_heuristic_strength(flush_draw, 1) == pytest.approx(0.48)
    assert postflop_heuristic_strength(no_draw, 1) == pytest.approx(0.24)

    shove_st = _make_hand(4, ("Ah", "Ad"), ["2c", "7d", "Jc", "4s", "8h"])
    apply_abstract_action(shove_st, ACT_ALL_IN, in_place=True)
    assert ScriptedAgent("maniac").act_batch([shove_st], np.random.default_rng(0))[0] == ACT_FOLD

    tag = ScriptedAgent("tag_rec")
    rng = np.random.default_rng(1)
    assert tag.act_batch([_preflop_facing_3bet(("Ah", "Ad"))], rng)[0] == ACT_ALL_IN
    assert tag.act_batch([_preflop_facing_3bet(("9h", "9d"))], rng)[0] == ACT_CHECK_CALL
    assert tag.act_batch([_preflop_facing_3bet(("7c", "2d"))], rng)[0] == ACT_FOLD

    bb_trash = _make_hand(2, ("7c", "2d"), ["Kc", "7d", "2s", "4c", "9h"])
    for _ in range(5):
        apply_concrete_action(bb_trash, CALL_ACTION, in_place=True)
    assert tag.act_batch([bb_trash], rng)[0] == ACT_CHECK_CALL

    sb_limp = _make_hand(1, ("Qh", "Td"), ["Kc", "7d", "2s", "4c", "9h"])
    for _ in range(4):
        apply_concrete_action(sb_limp, CALL_ACTION, in_place=True)
    assert tag.act_batch([sb_limp], rng)[0] == ACT_CHECK_CALL

    set_hand = _make_hand(2, ("7h", "7s"), ["7c", "Kd", "2s", "4c", "9h"])
    for _ in range(6):
        apply_concrete_action(set_hand, CALL_ACTION, in_place=True)
    apply_concrete_action(set_hand, RaiseAction(to=300), in_place=True)
    assert tag.act_batch([set_hand], np.random.default_rng(0))[0] == ACT_RAISE_LARGE


def test_duplicate_eval_head_to_head_and_lbr_probe() -> None:
    policy = _tiny_policy()
    tag_hero = ScriptedAgent("tag_rec")
    expected_pools: dict[OpponentPoolName, tuple[tuple[ArchetypeStyle, ...], float, float]] = {
        "random": (("random",) * 5, 16166.666667, 26711.635261),
        "station": (("station",) * 5, 29504.375, 32783.575802),
        "nit": (("nit",) * 5, -427.5, 1044.564327),
        "maniac": (("maniac",) * 5, 654.166667, 6837.395396),
        "tag_rec": (("tag_rec",) * 5, 0.0, 0.0),
        "mixed": (("station", "nit", "maniac", "tag_rec", "tag_rec"), 927.291667, 1459.187486),
    }
    for pool, (lineup, expected_mbb, expected_ci95) in expected_pools.items():
        assert opponent_styles_for(pool) == lineup
        res = evaluate_duplicate_6max(tag_hero, pool, num_deals=8, stack_mode="variable", seed=100)
        assert res.opponent_name == pool and res.hands_played == 48
        assert res.mbb_per_hand == pytest.approx(expected_mbb, abs=1e-4)
        assert res.ci95_mbb == pytest.approx(expected_ci95, abs=1e-4)

    always_fold = _tiny_policy(dominant_action=ACT_FOLD, bias_value=20.0)
    always_shove = _tiny_policy(dominant_action=ACT_ALL_IN, bias_value=20.0)
    shove_vs_fold = evaluate_agents_head_to_head(
        NeuralAgent(always_shove),
        NeuralAgent(always_fold),
        opponent_name="always_fold",
        num_deals=4,
        stack_mode="fixed",
        seed=7,
    )
    assert shove_vs_fold.mbb_per_hand == pytest.approx(1250.0)
    assert shove_vs_fold.ci95_mbb == pytest.approx(0.0, abs=1e-9)

    fold_vs_station = evaluate_duplicate_6max(
        NeuralAgent(always_fold), "station", num_deals=8, stack_mode="fixed", seed=100
    )
    fold_vs_nit = evaluate_duplicate_6max(
        NeuralAgent(always_fold), "nit", num_deals=8, stack_mode="fixed", seed=100
    )
    assert fold_vs_station.mbb_per_hand == pytest.approx(-250.0)
    assert fold_vs_station.mbb_per_hand < fold_vs_nit.mbb_per_hand < 0.0

    nit = ScriptedAgent("nit")
    mirror = evaluate_agents_head_to_head(nit, nit, opponent_name="nit_self", num_deals=4, seed=7)
    assert mirror.hands_played == 24
    assert mirror.mbb_per_hand == pytest.approx(0.0, abs=1e-9)
    assert mirror.ci95_mbb == pytest.approx(0.0, abs=1e-9)

    lbr_base = evaluate_multiway_lbr_probe(
        policy, num_deals=8, rollouts=8, stack_mode="variable", seed=99
    )
    assert lbr_base.opponent_name == "multiway_lbr" and lbr_base.hands_played == 48
    assert math.isfinite(lbr_base.mbb_per_hand)

    lbr_exploit = evaluate_multiway_lbr_probe(
        always_fold, num_deals=4, rollouts=4, stack_mode="fixed", seed=99
    )
    assert lbr_exploit.mbb_per_hand > 200.0

    class _NaNPolicy:
        def predict_batch(self, states: list[NLHEState]) -> np.ndarray:
            return np.full((len(states), NUM_ACTIONS), float("nan"), dtype=np.float32)

    with pytest.raises(ValueError, match="invalid probabilities"):
        evaluate_multiway_lbr_probe(
            cast(BatchPolicy, _NaNPolicy()), num_deals=1, rollouts=4, seed=1
        )


def test_offtree_neural_concrete_agent_h2h_and_3bet_lines() -> None:
    policy = _tiny_policy()
    biased = _tiny_policy(dominant_action=ACT_FOLD, bias_value=2.0)
    fixed_hand = _make_hand(3, ("Ah", "Ad"), ["2c", "7d", "Jc", "4s", "8h"])

    unpruned = {
        NeuralConcreteAgent(biased, prob_cutoff=0.0).act_batch(
            [fixed_hand], np.random.default_rng(s)
        )[0]
        for s in range(40)
    }
    pruned = {
        NeuralConcreteAgent(biased, prob_cutoff=0.25).act_batch(
            [fixed_hand], np.random.default_rng(s)
        )[0]
        for s in range(40)
    }
    assert pruned == {FOLD_ACTION}
    assert unpruned == {
        FOLD_ACTION,
        RaiseAction(to=250),
        RaiseAction(to=350),
        RaiseAction(to=10000),
    }

    hands = sample_random_hands(np.random.default_rng(4), 6, stack_mode="variable")
    for st, act in zip(
        hands,
        NeuralConcreteAgent(policy, prob_cutoff=0.05).act_batch(hands, np.random.default_rng(5)),
        strict=True,
    ):
        apply_concrete_action(st, act, in_place=False)

    with pytest.raises(RuntimeError, match="probability cutoff"):
        NeuralConcreteAgent(policy, prob_cutoff=0.99).act_batch(hands, np.random.default_rng(5))

    class _EvenBoardShoveAgent:
        def act_batch(
            self, states: list[NLHEState], _rng: np.random.Generator
        ) -> list[ConcreteAction]:
            actions: list[ConcreteAction] = []
            for st in states:
                seat = st.acting_seat
                if st.board[0] % 2 == 0 and st.raises_this_street == 0:
                    actions.append(RaiseAction(to=st.street_bets[seat] + st.seat_stack(seat)))
                elif st.current_bet > st.street_bets[seat]:
                    actions.append(FOLD_ACTION)
                else:
                    actions.append(CALL_ACTION)
            return actions

    always_fold = NeuralConcreteAgent(_tiny_policy(dominant_action=ACT_FOLD, bias_value=20.0))
    r1, r2, avg_mbb, avg_ci = evaluate_concrete_h2h(
        _EvenBoardShoveAgent(),
        always_fold,
        opponent_name="fold_bot",
        num_deals=2,
        stack_mode="fixed",
        fixed_stack_bb=100.0,
        seed=2,
    )
    assert r1.opponent_name == "1v5_fold_bot" and r2.opponent_name == "5v1_fold_bot"
    assert r1.hands_played == 12 and r2.hands_played == 12
    assert r1.stack_desc == "fixed 100bb" and r2.stack_desc == "fixed 100bb"
    assert r1.mbb_per_hand == pytest.approx(625.0) and r1.ci95_mbb == pytest.approx(1225.0)
    assert r1.bb_seat_mbb == pytest.approx(500.0)
    assert r2.mbb_per_hand == pytest.approx(125.0) and r2.ci95_mbb == pytest.approx(245.0)
    assert r2.bb_seat_mbb == pytest.approx(250.0)
    assert avg_mbb == pytest.approx(375.0)
    assert avg_ci == pytest.approx(624.62989, abs=1e-5)

    bb_aa = _make_hand(2, ("Ah", "Ad"), ["2c", "7d", "Jc", "4s", "8h"])
    for _ in range(5):
        apply_concrete_action(bb_aa, CALL_ACTION, in_place=True)
    assert ConcreteScriptedAgent("limp_trapper").act_batch([bb_aa], np.random.default_rng(0))[
        0
    ] == RaiseAction(to=700)

    trap_aa = _make_hand(3, ("Ah", "Ad"), ["2c", "7d", "Jc", "4s", "8h"])
    trapper = ConcreteScriptedAgent("limp_trapper")
    assert trapper.act_batch([trap_aa], np.random.default_rng(2))[0] == CALL_ACTION
    assert trapper.act_batch([trap_aa], np.random.default_rng(0))[0] == RaiseAction(to=300)

    aa_3b = _preflop_facing_3bet(("Ah", "Ad"))
    nn_3b = _preflop_facing_3bet(("9h", "9d"))
    det_styles: tuple[OffTreeStyle, ...] = ("limp_trapper", "offtree_postflop", "donk_multiway")
    for style in det_styles:
        agent = ConcreteScriptedAgent(style)
        assert agent.act_batch([aa_3b], np.random.default_rng(0))[0] == RaiseAction(to=10000)
        assert agent.act_batch([nn_3b], np.random.default_rng(0))[0] == CALL_ACTION
    offtree_pre = ConcreteScriptedAgent("offtree_preflop")
    assert offtree_pre.act_batch([aa_3b], np.random.default_rng(2))[0] == RaiseAction(to=1500)
    assert offtree_pre.act_batch([aa_3b], np.random.default_rng(0))[0] == RaiseAction(to=10000)
    assert offtree_pre.act_batch([nn_3b], np.random.default_rng(0))[0] == CALL_ACTION
