import pytest

from deepcfr.games.cards import parse_card
from deepcfr.games.hand_range import hand_class, parse_range


@pytest.mark.parametrize(
    ("text", "combos"),
    [
        ("AA", 6),
        ("AK", 16),
        ("KAs", 4),
        ("AKo", 12),
        ("TT+", 5 * 6),
        ("A9s+", 5 * 4),
        ("AhKh", 1),
        ("AK, AKs AhKh", 16),
        ("", 0),
    ],
)
def test_range_notation_covers_the_right_number_of_hands(text: str, combos: int) -> None:
    weights = parse_range(text)
    assert (weights == weights.T).all()
    assert weights.sum() == 2 * combos


def test_later_entries_override_earlier_weights() -> None:
    weights = parse_range("AK:0.5, AhKh:0.25")
    ace, king = parse_card("Ah"), parse_card("Kh")
    assert weights[ace, king] == 0.25
    assert weights[ace, parse_card("Ks")] == 0.5


@pytest.mark.parametrize("text", ["AAs", "AX", "AhAh", "AK:2", "AK:much", "AK:nan"])
def test_unreadable_ranges_are_rejected(text: str) -> None:
    with pytest.raises(ValueError, match=text):
        parse_range(text)


@pytest.mark.parametrize(("hand", "name"), [("KhAh", "AKs"), ("AhKs", "AKo"), ("AhAs", "AA")])
def test_hands_are_named_by_rank_and_suitedness(hand: str, name: str) -> None:
    assert hand_class(parse_card(hand[:2]), parse_card(hand[2:])) == name
