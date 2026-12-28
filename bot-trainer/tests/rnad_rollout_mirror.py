"""Python replica of natively dealt hands, advanced in lockstep with a native RNaD rollout."""

from dataclasses import replace
from itertools import permutations

import numpy as np

from deepcfr.features import LEGAL_ACTION_OFFSET, POSITION_OFFSET, SCALAR_OFFSET, SEAT_OFFSET
from deepcfr.games.cards import canonicalize_cards_batch
from deepcfr.games.icm import PrizeStakes
from deepcfr.games.nlhe6max import apply_abstract_action, deal_hand
from deepcfr.games.nlhe6max_state import FoldedSeat, NLHEState
from deepcfr.games.tables import TableBatch
from deepcfr.native.rnad_rollout import NativeRNaDBatch
from deepcfr.rnad.nlhe_trainer import rewards_bb
from deepcfr.rnad.transformer import (
    PRIZE_FEAT_OFFSET,
    SIX_MAX_STATE_FEAT_DIM,
    EncodedSequence,
    encode_action_sequences_batch,
)

_SUIT_MAPS = np.array(list(permutations(range(4))))
KL_ETA = 0.5


def _deal_with_first_actor_in_seat_0(state_feats: np.ndarray) -> NLHEState:
    raw = np.concatenate([np.zeros(7), state_feats[:SIX_MAX_STATE_FEAT_DIM]])
    extra = state_feats[SIX_MAX_STATE_FEAT_DIM:PRIZE_FEAT_OFFSET]
    extra_positions, extra_seats = np.split(extra, [3])
    # Tables with nine seats have at most two empty ones, so one of the last three is taken.
    num_seats = 9 if extra_seats.any() else 6
    seats = np.concatenate([raw[SEAT_OFFSET:LEGAL_ACTION_OFFSET], extra_seats])
    seats = seats.reshape(9, 4)[:num_seats]
    position = np.concatenate([raw[POSITION_OFFSET:SCALAR_OFFSET], extra_positions]).argmax()
    stacks = np.rint(np.expm1(5 * seats[:, :2]).sum(axis=1) * 100).astype(int).tolist()
    button = -int(position) % num_seats
    hole = [(0, 1)] * num_seats
    return deal_hand(button=button, stacks=stacks, hole=hole, board=(2, 3, 4, 5, 6))


def _with_actor_cards(state: NLHEState, card_ids: np.ndarray) -> NLHEState:
    raw = card_ids // 4 * 4 + _SUIT_MAPS[:, card_ids % 4]
    canonical = canonicalize_cards_batch(raw[:, :2], raw[:, 2:], np.full(24, state.street))
    cards = raw[(canonical == card_ids).all(axis=1).argmax()].tolist()
    return replace(state, hole=[(cards[0], cards[1])] * state.num_seats, board=tuple(cards[2:]))


def _rotated_stakes(tables: TableBatch, hand: int, state: NLHEState) -> PrizeStakes | None:
    if not tables.prizes[hand].any():
        return None
    others = tables.others[hand]
    return PrizeStakes(
        tables.prizes[hand], others[others > 0], np.array(state.initial_stacks, dtype=float)
    )


class RolloutMirror:
    def __init__(self, tables: TableBatch, fold_weight: float = 0.1) -> None:
        self.tables = tables
        self.action_weights = np.array([fold_weight, 1.0, 0.5, 0.5, 0.3, 0.3, 0.3, 0.1])
        self.rng = np.random.default_rng(5)
        self.hands: list[NLHEState] = []
        self.plies: list[list[np.ndarray]] = []
        self.kl_credits: list[float] = []
        self.last_steps: dict[tuple[int, int], int] = {}

    def infer(self, *views: np.ndarray) -> list[np.ndarray]:
        """Check infosets against Python, then act.

        Behavior and regularization log-probs identify the step and trajectory.
        """
        if not self.hands:
            self.hands = [_deal_with_first_actor_in_seat_0(row) for row in views[1]]
            for i, st in enumerate(self.hands):
                st.stakes = _rotated_stakes(self.tables, i, st)
        live = [(i, st) for i, st in enumerate(self.hands) if not st.is_terminal]
        legals = [st.legal_actions() for _, st in live]
        seen = [_with_actor_cards(st, ids) for (_, st), ids in zip(live, views[0], strict=True)]
        seqs = encode_action_sequences_batch(seen, legals)
        for view, name in zip(views, EncodedSequence.__slots__, strict=False):
            expected = np.stack([getattr(seq, name) for seq in seqs])
            np.testing.assert_allclose(view * 1.0, expected * 1.0, rtol=0, atol=1e-6)
        np.testing.assert_array_equal(views[4], [legal.mask() for legal in legals])
        actions = (views[4] * self.rng.random(views[4].shape) * self.action_weights).argmax(axis=1)
        steps = np.arange(len(live)) + sum(len(ply[0]) for ply in self.plies)
        owners = np.array([i * 9 + st.acting_seat for i, st in live])
        kl = steps % 9 / 4 - 0.75
        self.plies.append([*(view.copy() for view in views[:5]), actions, steps, owners])
        for (i, st), legal, action, step_kl in zip(live, legals, actions, kl, strict=True):
            self._credit_opponents(i, st, KL_ETA * step_kl)
            apply_abstract_action(st, action, legal, in_place=True)
        return [actions, steps, owners + kl, owners]

    def _credit_opponents(self, hand: int, st: NLHEState, penalty: float) -> None:
        opponents = [
            s for s, stack in enumerate(st.initial_stacks) if stack and s != st.acting_seat
        ]
        for step in (self.last_steps.get((hand, s)) for s in opponents):
            if step is not None:
                self.kl_credits[step] += penalty / len(opponents)
        self.last_steps[hand, st.acting_seat] = len(self.kl_credits)
        self.kl_credits.append(0.0)

    def check_rewards(self, batch: NativeRNaDBatch) -> None:
        """Check that rewards are KL credits, plus the payoff at the end of each trajectory."""
        ends = batch.traj_lengths.cumsum() - 1
        credits = np.array(self.kl_credits)[batch.behav_log_p.astype(int)]
        assert np.ptp(np.delete(credits, ends)) > 1.0
        np.testing.assert_allclose(
            np.delete(batch.rewards, ends), np.delete(credits, ends), atol=1e-5
        )
        self._check_payoffs(batch.rewards - credits, ends, batch.reg_log_p[ends].astype(int))

    def _check_payoffs(self, rewards: np.ndarray, ends: np.ndarray, owners: np.ndarray) -> None:
        hs, ss = owners // 9, owners % 9
        chk = [
            (i, h, s)
            for i, h, s in zip(ends.tolist(), hs.tolist(), ss.tolist(), strict=True)
            if (isinstance(self.hands[h].seats[s], FoldedSeat) and self.hands[h].stakes is None)
            or sum(not isinstance(st, FoldedSeat) for st in self.hands[h].seats) == 1
        ]
        assert len(chk) >= 20 and any(rewards[i] > 0.0 for i, _, _ in chk)
        exp = [rewards_bb(self.hands[h])[s] for _, h, s in chk]
        np.testing.assert_allclose([rewards[i] for i, _, _ in chk], exp, atol=1e-5)
        n, dealt = len(self.hands), [sum(s > 0 for s in st.initial_stacks) for st in self.hands]
        everyone_acted = np.bincount(hs, minlength=n) == dealt
        only_table = ~self.tables.others.any(axis=1)
        full = np.bincount(hs, rewards[ends], n)[everyone_acted & only_table]
        assert len(full) > 100 and np.allclose(full, 0.0, atol=1e-3)
