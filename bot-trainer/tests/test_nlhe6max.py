"""Tests for 6-max variable-stack NLHE state machine: zero-sum, side pots, min-raise, all-ins."""

import numpy as np
import pytest

from deepcfr.games.abstraction import (
    ACT_ALL_IN,
    ACT_CHECK_CALL,
    ACT_FOLD,
    ACT_RAISE_OVERBET,
    LegalActionSet,
    LegalRaise,
)
from deepcfr.games.cards import parse_card
from deepcfr.games.nlhe6max import (
    apply_abstract_action,
    apply_concrete_action,
    deal_hand,
    sample_random_hands,
)
from deepcfr.games.nlhe6max_state import (
    CALL_ACTION,
    FOLD_ACTION,
    ActiveSeat,
    FoldedSeat,
    RaiseAction,
)


def test_fuzz_variable_stack_hands_always_zero_sum() -> None:
    rng = np.random.default_rng(2026)
    hands = sample_random_hands(
        rng, 1000, stack_mode="variable", min_stack_bb=10.0, max_stack_bb=250.0
    )
    for st in hands:
        steps = 0
        while not st.is_terminal:
            legal = st.legal_actions()
            action_ids = [act.action_id for act in legal.actions]
            assert len(action_ids) > 0
            act = action_ids[int(rng.integers(0, len(action_ids)))]
            apply_abstract_action(st, act, legal, in_place=True)
            steps += 1
            assert steps < 200, "Hand failed to terminate"
        assert st.payoffs is not None
        assert sum(st.payoffs) == 0, f"Non-zero-sum payoffs: {st.payoffs}"
        for i in range(6):
            assert st.payoffs[i] >= -st.initial_stacks[i]
            assert st.seat_stack(i) >= 0


def test_three_way_side_pot_split_exact() -> None:
    board = (
        parse_card("Ts"),
        parse_card("Js"),
        parse_card("Qs"),
        parse_card("9d"),
        parse_card("2c"),
    )
    holes = [
        (parse_card("3c"), parse_card("4d")),
        (parse_card("3h"), parse_card("4h")),
        (parse_card("3d"), parse_card("4s")),
        (parse_card("As"), parse_card("Ks")),
        (parse_card("Kd"), parse_card("8c")),
        (parse_card("7h"), parse_card("6d")),
    ]
    stacks = [10000, 10000, 10000, 1000, 3000, 5000]
    st = deal_hand(button=0, stacks=stacks, hole=holes, board=board)
    assert st.acting_seat == 3

    apply_concrete_action(st, RaiseAction(to=1000), in_place=True)
    apply_concrete_action(st, RaiseAction(to=3000), in_place=True)
    apply_concrete_action(st, CALL_ACTION, in_place=True)
    apply_concrete_action(st, FOLD_ACTION, in_place=True)
    apply_concrete_action(st, FOLD_ACTION, in_place=True)
    apply_concrete_action(st, FOLD_ACTION, in_place=True)

    assert st.is_terminal
    assert sum(st.payoffs) == 0
    assert st.payoffs[3] == 2150
    assert st.payoffs[4] == 1000
    assert st.payoffs[5] == -3000
    assert st.payoffs[1] == -50
    assert st.payoffs[2] == -100


def test_short_allin_does_not_reopen_betting() -> None:
    rng = np.random.default_rng(7)
    st = sample_random_hands(rng, 1, stack_mode="fixed", fixed_stack_bb=100.0)[0]
    st = deal_hand(
        button=0,
        stacks=[10000, 10000, 10000, 10000, 320, 10000],
        hole=st.hole,
        board=st.board,
    )
    apply_concrete_action(st, RaiseAction(to=300), in_place=True)
    apply_concrete_action(st, RaiseAction(to=320), in_place=True)
    apply_concrete_action(st, FOLD_ACTION, in_place=True)
    apply_concrete_action(st, FOLD_ACTION, in_place=True)
    apply_concrete_action(st, FOLD_ACTION, in_place=True)
    apply_concrete_action(st, FOLD_ACTION, in_place=True)
    assert st.acting_seat == 3
    legal = st.legal_actions()
    mask = legal.mask()
    assert mask[ACT_FOLD] and mask[ACT_CHECK_CALL]
    assert not legal.raises(), f"Short all-in erroneously reopened raising: {legal}"
    with pytest.raises(ValueError):
        apply_abstract_action(st, ACT_RAISE_OVERBET)


def test_heads_up_all_in_blinds_and_odd_chip_split() -> None:
    board = (
        parse_card("As"),
        parse_card("Ks"),
        parse_card("Qs"),
        parse_card("Js"),
        parse_card("Ts"),
    )
    holes = [
        (parse_card("2c"), parse_card("3d")),
        (parse_card("4c"), parse_card("5d")),
        (parse_card("6c"), parse_card("7d")),
        (parse_card("8c"), parse_card("9d")),
        (parse_card("2h"), parse_card("3h")),
        (parse_card("4h"), parse_card("5h")),
    ]
    all_in_blinds = deal_hand(button=0, stacks=[0, 50, 0, 100, 0, 0], hole=holes, board=board)
    assert all_in_blinds.payoffs == [0, 0, 0, 0, 0, 0]
    assert all_in_blinds.legal_actions() == LegalActionSet(())
    with pytest.raises(ValueError, match="terminal"):
        _ = all_in_blinds.acting_seat
    with pytest.raises(ValueError, match="terminal"):
        apply_concrete_action(all_in_blinds, CALL_ACTION)

    odd_split = deal_hand(
        button=0, stacks=[1001, 0, 0, 1001, 0, 0], hole=holes, board=board, small_blind=51
    )
    assert odd_split.acting_seat == 0
    with pytest.raises(ValueError, match="active hand"):
        _ = odd_split.payoffs
    apply_concrete_action(odd_split, RaiseAction(to=1001), in_place=True)
    apply_concrete_action(odd_split, CALL_ACTION, in_place=True)
    assert odd_split.payoffs == [0, 0, 0, 0, 0, 0]

    three_way_odd = deal_hand(
        button=0, stacks=[500, 500, 500, 0, 0, 0], hole=holes, board=board, small_blind=51
    )
    apply_concrete_action(three_way_odd, CALL_ACTION, in_place=True)
    apply_concrete_action(three_way_odd, FOLD_ACTION, in_place=True)
    apply_concrete_action(three_way_odd, CALL_ACTION, in_place=True)
    for _ in range(6):
        apply_concrete_action(three_way_odd, CALL_ACTION, in_place=True)
    assert three_way_odd.payoffs == [25, -51, 26, 0, 0, 0]


def test_nlhe_domain_and_action_boundary_validation() -> None:
    board = (
        parse_card("2c"),
        parse_card("3d"),
        parse_card("4h"),
        parse_card("5s"),
        parse_card("9c"),
    )
    holes = [(parse_card("As"), parse_card("Kd")), (parse_card("Qs"), parse_card("Jd"))]

    with pytest.raises(ValueError, match="positive raise_to"):
        LegalRaise(action_id=2, raise_to=0)
    with pytest.raises(ValueError, match="positive stack"):
        ActiveSeat(stack=0)
    with pytest.raises(ValueError, match="non-negative stack"):
        FoldedSeat(stack=-1)
    with pytest.raises(ValueError, match="non-negative"):
        deal_hand(button=0, stacks=[-10, 500], hole=holes, board=board)
    with pytest.raises(ValueError, match="Expected 2 hole pairs"):
        deal_hand(button=0, stacks=[500, 500], hole=holes[:1], board=board)
    with pytest.raises(ValueError, match="at least 2 players"):
        deal_hand(button=0, stacks=[500, 0], hole=holes, board=board)

    rng = np.random.default_rng(1)
    narrow = sample_random_hands(
        rng, 4, stack_mode="variable", min_stack_bb=2.01, max_stack_bb=2.02
    )
    assert len(narrow) == 4
    assert all(201 <= s <= 202 for h in narrow for s in h.initial_stacks)

    with pytest.raises(ValueError, match="fixed_stack_bb"):
        sample_random_hands(rng, 1, stack_mode="fixed", fixed_stack_bb=0.0)
    with pytest.raises(ValueError, match="min_stack_bb"):
        sample_random_hands(rng, 1, min_stack_bb=1.0, max_stack_bb=5.0)
    with pytest.raises(ValueError, match="whole chip"):
        sample_random_hands(rng, 1, min_stack_bb=2.001, max_stack_bb=2.002)

    st = deal_hand(button=0, stacks=[1000, 1000], hole=holes, board=board)
    with pytest.raises(ValueError, match="illegal raise"):
        apply_concrete_action(st, RaiseAction(to=150))
    apply_concrete_action(st, CALL_ACTION, in_place=True)
    with pytest.raises(ValueError, match="cannot fold"):
        apply_concrete_action(st, FOLD_ACTION)
    apply_concrete_action(st, RaiseAction(to=1000), in_place=True)
    with pytest.raises(ValueError, match="cannot raise"):
        apply_concrete_action(st, RaiseAction(to=1100))


def test_unopened_preflop_all_in_capped_at_30bb() -> None:
    board = (
        parse_card("2c"),
        parse_card("7d"),
        parse_card("Jc"),
        parse_card("4s"),
        parse_card("8h"),
    )
    holes = [(parse_card("As"), parse_card("Ad")), (parse_card("Ks"), parse_card("Kd"))]

    deep_open = deal_hand(button=0, stacks=[10000, 10000], hole=holes, board=board)
    assert not deep_open.legal_actions().mask()[ACT_ALL_IN]

    above_cap = deal_hand(button=0, stacks=[3100, 3100], hole=holes, board=board)
    assert not above_cap.legal_actions().mask()[ACT_ALL_IN]

    at_cap = deal_hand(button=0, stacks=[3000, 3000], hole=holes, board=board)
    assert at_cap.legal_actions().mask()[ACT_ALL_IN]

    apply_concrete_action(deep_open, RaiseAction(to=250), in_place=True)
    assert deep_open.legal_actions().mask()[ACT_ALL_IN]

    flop_spot = deal_hand(button=0, stacks=[10000, 10000], hole=holes, board=board)
    apply_concrete_action(flop_spot, CALL_ACTION, in_place=True)
    apply_concrete_action(flop_spot, CALL_ACTION, in_place=True)
    assert flop_spot.street == 1
    assert flop_spot.legal_actions().mask()[ACT_ALL_IN]
