"""Differential and edge-case tests for the vectorized 7-card evaluator."""

from itertools import combinations

import numpy as np
import pytest

from deepcfr.games.cards import (
    ABSENT_CARD,
    canonicalize_cards_batch,
    compute_hand_strength_pct,
    evaluate_5to7_batch,
    evaluate_7cards_batch,
    evaluate_hand_5to7,
    hand_class_169,
    parse_card,
)

_CATEGORY_BY_RANK_PATTERN = {
    (4, 1): 7,
    (3, 2): 6,
    (3, 1, 1): 3,
    (2, 2, 1): 2,
    (2, 1, 1, 1): 1,
    (1, 1, 1, 1, 1): 0,
}


def _naive_straight_high(distinct_ranks_desc: list[int]) -> int | None:
    if len(distinct_ranks_desc) != 5:
        return None
    if distinct_ranks_desc[0] - distinct_ranks_desc[4] == 4:
        return distinct_ranks_desc[0]
    if distinct_ranks_desc == [12, 3, 2, 1, 0]:
        return 3
    return None


def _naive_eval_5(cards: tuple[int, ...]) -> tuple[int, ...]:
    ranks = sorted((c // 4 for c in cards), reverse=True)
    is_flush = len({c % 4 for c in cards}) == 1
    straight_high = _naive_straight_high(sorted(set(ranks), reverse=True))
    groups = sorted(((ranks.count(r), r) for r in set(ranks)), reverse=True)
    category = _CATEGORY_BY_RANK_PATTERN[tuple(cnt for cnt, _ in groups)]
    grouped_ranks = [r for _, r in groups]

    if straight_high is not None and is_flush:
        return (8, straight_high)
    if category >= 6:
        return (category, *grouped_ranks)
    if is_flush:
        return (5, *ranks)
    if straight_high is not None:
        return (4, straight_high)
    return (category, *grouped_ranks)


def _naive_eval_7(cards: list[int]) -> tuple[int, ...]:
    return max(_naive_eval_5(comb) for comb in combinations(cards, 5))


def test_differential_random_7card_hands() -> None:
    rng = np.random.default_rng(12345)
    n = 3000
    h1 = np.array([rng.choice(52, size=7, replace=False) for _ in range(n)], dtype=np.int32)
    h2 = np.array([rng.choice(52, size=7, replace=False) for _ in range(n)], dtype=np.int32)

    s1 = evaluate_7cards_batch(h1)
    s2 = evaluate_7cards_batch(h2)

    for i in range(n):
        n1 = _naive_eval_7(h1[i].tolist())
        n2 = _naive_eval_7(h2[i].tolist())
        expected_cmp = (n1 > n2) - (n1 < n2)
        actual_cmp = (int(s1[i]) > int(s2[i])) - (int(s1[i]) < int(s2[i]))
        assert actual_cmp == expected_cmp, f"Mismatch at {i}: {h1[i]} vs {h2[i]}"


def test_royal_flush_beats_wheel_straight_flush() -> None:
    royal = [parse_card(s) for s in ["As", "Ks", "Qs", "Js", "Ts", "2c", "3d"]]
    wheel_sf = [parse_card(s) for s in ["Ah", "2h", "3h", "4h", "5h", "Kc", "Qd"]]
    assert evaluate_hand_5to7(royal) > evaluate_hand_5to7(wheel_sf)


def test_three_pairs_uses_third_pair_rank_as_kicker() -> None:
    three_pair_j = [parse_card(s) for s in ["Ks", "Kh", "Qs", "Qh", "Js", "Jh", "2c"]]
    three_pair_t = [parse_card(s) for s in ["Kd", "Kc", "Qd", "Qc", "9s", "9h", "Tc"]]
    assert evaluate_hand_5to7(three_pair_j) > evaluate_hand_5to7(three_pair_t)


def test_five_card_quads_breaks_ties_by_kicker() -> None:
    quads_a = [parse_card(s) for s in ["9s", "9h", "9d", "9c", "As"]]
    quads_k = [parse_card(s) for s in ["9s", "9h", "9d", "9c", "Ks"]]
    assert evaluate_hand_5to7(quads_a) > evaluate_hand_5to7(quads_k)


def test_canonicalization_suit_isomorphism() -> None:
    hole = np.array(
        [
            [parse_card("Kh"), parse_card("Ah")],
            [parse_card("As"), parse_card("Ks")],
        ],
        dtype=np.int32,
    )
    board = np.array(
        [
            [
                parse_card("2c"),
                parse_card("Qh"),
                parse_card("Jh"),
                parse_card("9d"),
                parse_card("3s"),
            ],
            [
                parse_card("Qs"),
                parse_card("2d"),
                parse_card("Js"),
                parse_card("9c"),
                parse_card("3h"),
            ],
        ],
        dtype=np.int32,
    )
    street = np.array([1, 1], dtype=np.int32)
    canon = canonicalize_cards_batch(hole, board, street)
    assert np.array_equal(canon[0], canon[1])
    assert canon[0, 5] == ABSENT_CARD and canon[0, 6] == ABSENT_CARD
    assert hand_class_169(parse_card("Kh"), parse_card("Ah")) == "AKs"
    assert hand_class_169(parse_card("Kd"), parse_card("Ah")) == "AKo"
    assert hand_class_169(parse_card("Qd"), parse_card("Qs")) == "QQ"


def test_card_evaluator_empty_batch_and_input_validation() -> None:
    empty = evaluate_5to7_batch(np.empty((0, 5), dtype=np.int32))
    assert empty.shape == (0,) and empty.dtype == np.int32

    with pytest.raises(ValueError, match="Invalid card string"):
        parse_card("Asd")
    with pytest.raises(ValueError, match="Expected last dimension 7"):
        evaluate_7cards_batch(np.zeros((1, 5), dtype=np.int32))
    with pytest.raises(ValueError, match=r"Need 5\.\.7 cards"):
        evaluate_5to7_batch(np.zeros((1, 4), dtype=np.int32))
    with pytest.raises(ValueError, match=r"Need 5\.\.7 cards"):
        evaluate_hand_5to7([parse_card("As"), parse_card("Ks"), parse_card("Qs"), parse_card("Js")])
    with pytest.raises(ValueError, match="3, 4, or 5 visible board cards"):
        compute_hand_strength_pct(
            (parse_card("As"), parse_card("Ks")), [parse_card("2c"), parse_card("3d")]
        )

    valid_board = np.array([[0, 1, 2, 3, 4]], dtype=np.int32)
    with pytest.raises(ValueError, match="Hole card IDs"):
        canonicalize_cards_batch(
            np.array([[ABSENT_CARD, 0]], dtype=np.int32), valid_board, np.array([0], dtype=np.int32)
        )
    with pytest.raises(ValueError, match="Board card IDs"):
        canonicalize_cards_batch(
            np.array([[0, 1]], dtype=np.int32),
            np.array([[99, 1, 2, 3, 4]], dtype=np.int32),
            np.array([1], dtype=np.int32),
        )
