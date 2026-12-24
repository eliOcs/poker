"""Standard range notation, such as `TT+, A5s+, KQo:0.5, AhKh`, as weights over exact hands."""

from __future__ import annotations

import re
from collections.abc import Iterator

import numpy as np

from .cards import RANK_TO_INT, RANKS, SUITS, CardId, parse_card

_CLASS = re.compile(r"([2-9TJQKA])([2-9TJQKA])([so]?)(\+?)")
_COMBO = re.compile(r"[2-9TJQKA][cdhs][2-9TJQKA][cdhs]")


def hand_class(a: CardId, b: CardId) -> str:
    """Name a hand by ranks and suitedness, such as `AKs`, `AKo` or `AA`."""
    hi, lo = max(a, b), min(a, b)
    ranks = RANKS[hi // 4] + RANKS[lo // 4]
    if hi // 4 == lo // 4:
        return ranks
    return ranks + ("s" if hi % 4 == lo % 4 else "o")


def _class_hands(hi: int, lo: int, suits: str) -> Iterator[tuple[int, int]]:
    for s in range(len(SUITS)):
        for t in range(len(SUITS)):
            if (hi == lo and s <= t) or (suits == "s" and s != t) or (suits == "o" and s == t):
                continue
            yield hi * 4 + s, lo * 4 + t


def _hands(entry: str) -> Iterator[tuple[int, int]]:
    if _COMBO.fullmatch(entry) and entry[:2] != entry[2:]:
        yield parse_card(entry[:2]), parse_card(entry[2:])
        return
    match = _CLASS.fullmatch(entry)
    if match is None or (match[1] == match[2] and match[3]):
        raise ValueError(f"Cannot read {entry!r} in the range")
    hi, lo = sorted((RANK_TO_INT[match[1]], RANK_TO_INT[match[2]]), reverse=True)
    if match[4] == "":
        yield from _class_hands(hi, lo, match[3])
    elif hi == lo:
        for rank in range(hi, len(RANKS)):
            yield from _class_hands(rank, rank, "")
    else:
        for kicker in range(lo, hi):
            yield from _class_hands(hi, kicker, match[3])


def parse_range(text: str) -> np.ndarray:
    """Weights [52, 52] by card, symmetric; a later entry overrides an earlier one."""
    weights = np.zeros((52, 52), dtype=np.float32)
    for entry in text.replace(",", " ").split():
        hands, _, weight = entry.partition(":")
        try:
            w = float(weight or 1.0)
        except ValueError:
            w = -1.0
        if not 0.0 <= w <= 1.0:
            raise ValueError(f"The weight in {entry!r} must be between 0 and 1")
        for a, b in _hands(hands):
            weights[a, b] = weights[b, a] = w
    return weights
