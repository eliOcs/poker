"""Copy how an engine plays, searches included, into a network that is fast enough to attack."""

from __future__ import annotations

import itertools
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, fields
from itertools import chain

import numpy as np
import torch

from deepcfr.arena import EngineChoice
from deepcfr.engine_match import Challenger, share_deals
from deepcfr.evaluator import sample_from_probs
from deepcfr.games.abstraction import (
    ACT_CHECK_CALL,
    ACT_FOLD,
    NUM_ACTIONS,
    AbstractActionId,
    LegalActionSet,
)
from deepcfr.games.nlhe6max import abstract_action_to_concrete, apply_concrete_action
from deepcfr.games.nlhe6max_state import (
    BIG_BLIND,
    ConcreteAction,
    FoldAction,
    NLHEState,
    RaiseAction,
    TerminalPhase,
)
from deepcfr.games.tables import TableBatch
from deepcfr.rnad import ActionSequenceTransformer, encode_action_sequence, rnad_policy

_WILD_SEATS = 0.35
_WILD_ACTIONS = (0.1, 0.3, 0.6)
_ODD_ACTIONS = 0.02
_DECISIONS_AT_ONCE = 4096


@dataclass(frozen=True, slots=True)
class RecordedPlay:
    """What the network would read before each decision, and what the engine played there."""

    card_ids: np.ndarray
    state_feats: np.ndarray
    action_tokens: np.ndarray
    action_pad_mask: np.ndarray
    legal_mask: np.ndarray
    probs: np.ndarray  # of every menu action
    won_bb: np.ndarray  # by the end of the hand
    deal: np.ndarray
    street: np.ndarray
    searched: np.ndarray

    def __len__(self) -> int:
        return len(self.deal)

    def lessons(self) -> list[np.ndarray]:
        """What a network learns from: infosets, legal actions, their probabilities and results."""
        infosets = [self.card_ids, self.state_feats, self.action_tokens, self.action_pad_mask]
        return [*infosets, self.legal_mask, self.probs, self.won_bb]

    def take(self, rows: np.ndarray) -> RecordedPlay:
        return RecordedPlay(*(getattr(self, field.name)[rows] for field in fields(self)))


def _menu_action(action: ConcreteAction, legal: LegalActionSet) -> AbstractActionId:
    """The closest action on the network's menu: the engine bets other sizes too."""
    if isinstance(action, FoldAction):
        return ACT_FOLD
    if not isinstance(action, RaiseAction):
        return ACT_CHECK_CALL
    return min(legal.raises(), key=lambda own: abs(np.log(own.raise_to / action.to))).action_id


def menu_probs(strategy: Sequence[EngineChoice], legal: LegalActionSet) -> np.ndarray:
    """Share the engine's play out over the network's menu."""
    probs = np.zeros(NUM_ACTIONS, dtype=np.float32)
    for choice in strategy:
        probs[_menu_action(choice.action, legal)] += choice.p
    return probs


@dataclass(frozen=True, slots=True)
class _WildSeats:
    """How often each seat acts at random, and how it then likes each menu action.

    Engines that only meet themselves never show how they answer unusual play.
    """

    share: np.ndarray
    style: np.ndarray

    def act(
        self, state: NLHEState, strategy: Sequence[EngineChoice], rng: np.random.Generator
    ) -> ConcreteAction:
        seat = state.acting_seat
        if rng.random() >= self.share[seat]:
            probs = np.array([[choice.p for choice in strategy]])
            return strategy[sample_from_probs(probs, rng)[0]].action
        legal = state.legal_actions()
        action_ids = [action.action_id for action in legal.actions]
        likes = self.style[seat, action_ids]
        chosen = legal.actions[rng.choice(len(action_ids), p=likes / likes.sum())]
        return abstract_action_to_concrete(state, chosen.action_id, legal)


def _sample_wild_seats(rng: np.random.Generator, seats: int) -> _WildSeats:
    wild = np.where(rng.random(seats) < _WILD_SEATS, rng.choice(_WILD_ACTIONS, seats), _ODD_ACTIONS)
    return _WildSeats(wild, rng.dirichlet(np.ones(NUM_ACTIONS), seats))


def _record_hand(
    dealt: NLHEState, deal: int, engine: Challenger, rng: np.random.Generator
) -> RecordedPlay:
    wild = _sample_wild_seats(rng, dealt.num_seats)
    hand, decisions = dealt, []
    while not isinstance(hand.phase, TerminalPhase):
        legal, street = hand.legal_actions(), hand.street
        searches = engine.decisions[street, "search"]
        strategy = engine.query_strategy(hand)
        searched = engine.decisions[street, "search"] > searches
        seen = encode_action_sequence(hand, legal)
        infoset = (seen.card_ids, seen.state_feats, seen.action_tokens, seen.action_pad_mask)
        play = (legal.mask(), menu_probs(strategy, legal))
        decisions.append((hand.acting_seat, [*infoset, *play], (deal, street, searched)))
        hand = apply_concrete_action(hand, wild.act(hand, strategy, rng))
    won_bb = np.array(hand.phase.payoffs, dtype=np.float32) / BIG_BLIND
    rows = [[*seen, won_bb[seat], *about] for seat, seen, about in decisions]
    return RecordedPlay(*(np.stack(column) for column in zip(*rows, strict=True)))


def record_play(
    start_engine: Callable[[], Challenger], tables: TableBatch, *, seed: int, workers: int
) -> RecordedPlay:
    """Let an engine play every table against itself, with some odd actions, and record it."""

    def play_share(deals: Iterator[tuple[int, NLHEState]]) -> list[RecordedPlay]:
        with start_engine() as engine:
            return [
                _record_hand(dealt, deal, engine, np.random.default_rng([seed, deal]))
                for deal, dealt in deals
            ]

    shares = share_deals(play_share, tables, seed=seed, workers=workers)
    hands = sorted(chain(*shares), key=lambda hand: hand.deal[0])
    columns = (
        np.concatenate([getattr(hand, field.name) for hand in hands])
        for field in fields(RecordedPlay)
    )
    return RecordedPlay(*columns)


@dataclass(frozen=True, slots=True)
class PlayDifference:
    """The mean share of its play that a network takes elsewhere in one kind of decision."""

    kind: str
    share: float
    decisions: int


@torch.no_grad()
def compare_play(
    net: ActionSequenceTransformer, play: RecordedPlay, *, device: torch.device
) -> list[PlayDifference]:
    """How far a network's play is from the recorded one, by street and by whether it was searched."""
    policy, shares = rnad_policy(net), []
    for rows in np.array_split(np.arange(len(play)), len(play) // _DECISIONS_AT_ONCE + 1):
        *infosets, legal, probs, _won = (
            torch.as_tensor(column, device=device) for column in play.take(rows).lessons()
        )
        shares.append((policy(infosets, legal) - probs).abs().sum(dim=1).cpu().numpy() / 2)
    share = np.concatenate(shares)
    kinds = itertools.product((False, True), enumerate(("preflop", "flop", "turn", "river")))
    found = [
        (f"{name} {'search' if searched else 'blueprint'}", rows)
        for searched, (street, name) in kinds
        if (rows := (play.searched == searched) & (play.street == street)).any()
    ]
    return [
        PlayDifference(name, float(share[rows].mean()), int(rows.sum())) for name, rows in found
    ]
