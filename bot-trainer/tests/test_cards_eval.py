"""Differential and edge-case tests for the vectorized 7-card evaluator."""

from itertools import combinations

import numpy as np

from deepcfr.games.cards import (
    ABSENT_CARD,
    canonicalize_cards_batch,
    evaluate_7cards_batch,
    evaluate_hand_5to7,
    hand_class_169,
    parse_card,
)


def _naive_eval_5(cards: tuple[int, ...]) -> tuple[int, ...]:  # noqa: C901
    ranks = sorted((c // 4 for c in cards), reverse=True)
    suits = [c % 4 for c in cards]
    is_flush = len(set(suits)) == 1
    unique_r = sorted(set(ranks), reverse=True)
    is_straight = False
    st_hi = 0
    if len(unique_r) == 5:
        if unique_r[0] - unique_r[4] == 4:
            is_straight = True
            st_hi = unique_r[0]
        elif unique_r == [12, 3, 2, 1, 0]:
            is_straight = True
            st_hi = 3

    counts: dict[int, int] = {}
    for r in ranks:
        counts[r] = counts.get(r, 0) + 1
    groups = sorted(((cnt, r) for r, cnt in counts.items()), reverse=True)
    pat = [cnt for cnt, _ in groups]
    gr = [r for _, r in groups]

    if is_straight and is_flush:
        return (8, st_hi)
    if pat == [4, 1]:
        return (7, gr[0], gr[1])
    if pat == [3, 2]:
        return (6, gr[0], gr[1])
    if is_flush:
        return (5, *ranks)
    if is_straight:
        return (4, st_hi)
    if pat == [3, 1, 1]:
        return (3, gr[0], gr[1], gr[2])
    if pat == [2, 2, 1]:
        return (2, gr[0], gr[1], gr[2])
    if pat == [2, 1, 1, 1]:
        return (1, gr[0], gr[1], gr[2], gr[3])
    return (0, *ranks)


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
