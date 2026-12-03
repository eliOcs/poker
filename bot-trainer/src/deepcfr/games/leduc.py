"""Standard 2-player Leduc Hold'em for exact GPU-CFR & Deep CFR verification."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, TypeGuard

NUM_CARDS = 6
NUM_ACTIONS = 3
ACTION_FOLD: Literal[0] = 0
ACTION_CALL: Literal[1] = 1
ACTION_RAISE: Literal[2] = 2

LeducCard = Literal[0, 1, 2, 3, 4, 5]
LEDUC_DECK: tuple[LeducCard, ...] = (0, 1, 2, 3, 4, 5)
LeducAction = Literal[0, 1, 2]
LeducPlayer = Literal[0, 1]

BET_SIZES = (2, 4)
MAX_RAISES_PER_ROUND = 2
ANTE = 1
LEDUC_FEATURE_DIM = 32


@dataclass(frozen=True)
class DealHoleChance:
    pass


@dataclass(frozen=True)
class DealBoardChance:
    hole: tuple[LeducCard, LeducCard]
    r0_history: tuple[LeducAction, ...]


@dataclass(frozen=True)
class PreflopDecision:
    acting: LeducPlayer
    hole: tuple[LeducCard, LeducCard]
    r0_history: tuple[LeducAction, ...]


@dataclass(frozen=True)
class FlopDecision:
    acting: LeducPlayer
    hole: tuple[LeducCard, LeducCard]
    board: LeducCard
    r0_history: tuple[LeducAction, ...]
    r1_history: tuple[LeducAction, ...]


@dataclass(frozen=True)
class PreflopFoldTerminal:
    winner: LeducPlayer
    hole: tuple[LeducCard, LeducCard]
    r0_history: tuple[LeducAction, ...]


@dataclass(frozen=True)
class FlopFoldTerminal:
    winner: LeducPlayer
    hole: tuple[LeducCard, LeducCard]
    board: LeducCard
    r0_history: tuple[LeducAction, ...]
    r1_history: tuple[LeducAction, ...]


@dataclass(frozen=True)
class ShowdownTerminal:
    hole: tuple[LeducCard, LeducCard]
    board: LeducCard
    r0_history: tuple[LeducAction, ...]
    r1_history: tuple[LeducAction, ...]


DecisionNode = PreflopDecision | FlopDecision
LeducNode = (
    DealHoleChance
    | DealBoardChance
    | DecisionNode
    | PreflopFoldTerminal
    | FlopFoldTerminal
    | ShowdownTerminal
)
DEAL_HOLE_CHANCE = DealHoleChance()


def is_decision_node(node: LeducNode) -> TypeGuard[DecisionNode]:
    return isinstance(node, (PreflopDecision, FlopDecision))


def require_decision_node(node: LeducNode, context: str) -> DecisionNode:
    if not is_decision_node(node):
        raise ValueError(f"{context} called on non-decision node: {node!r}")
    return node


def card_rank(card: LeducCard) -> int:
    return card // 2


@dataclass(frozen=True)
class LeducState:
    bets: tuple[int, int]
    node: LeducNode

    @property
    def is_chance(self) -> bool:
        return isinstance(self.node, (DealHoleChance, DealBoardChance))

    @property
    def is_terminal(self) -> bool:
        return isinstance(self.node, (PreflopFoldTerminal, FlopFoldTerminal, ShowdownTerminal))

    @property
    def acting(self) -> LeducPlayer:
        return require_decision_node(self.node, "acting").acting

    def legal_actions(self) -> list[LeducAction]:
        if not is_decision_node(self.node):
            return []
        p = self.node.acting
        facing_bet = self.bets[p] < self.bets[1 - p]
        actions: list[LeducAction] = []
        if facing_bet:
            actions.append(ACTION_FOLD)
        actions.append(ACTION_CALL)
        round_history = (
            self.node.r1_history if isinstance(self.node, FlopDecision) else self.node.r0_history
        )
        raises_this_round = sum(1 for a in round_history if a == ACTION_RAISE)
        if raises_this_round < MAX_RAISES_PER_ROUND:
            actions.append(ACTION_RAISE)
        return actions

    def infoset_key(self, player: LeducPlayer | None = None) -> str:
        decision = require_decision_node(self.node, "infoset_key")
        p = decision.acting if player is None else player
        priv_rank = card_rank(decision.hole[p])
        r0 = "".join(str(a) for a in decision.r0_history)
        if isinstance(decision, FlopDecision):
            board_str = str(card_rank(decision.board))
            r1 = "".join(str(a) for a in decision.r1_history)
        else:
            board_str = "-"
            r1 = ""
        return f"p{p}:c{priv_rank}:b{board_str}:{r0}/{r1}"

    def terminal_utility_p0(self) -> float:
        if isinstance(self.node, (PreflopFoldTerminal, FlopFoldTerminal)):
            return float(self.bets[1]) if self.node.winner == 0 else -float(self.bets[0])
        if isinstance(self.node, ShowdownTerminal):
            r0 = card_rank(self.node.hole[0])
            r1 = card_rank(self.node.hole[1])
            rb = card_rank(self.node.board)
            s0 = (1 if r0 == rb else 0, r0)
            s1 = (1 if r1 == rb else 0, r1)
            if s0 > s1:
                return float(self.bets[1])
            if s1 > s0:
                return -float(self.bets[0])
            return 0.0
        raise ValueError("terminal_utility_p0 called on non-terminal state")

    def encode_features(self, player: LeducPlayer | None = None) -> list[float]:
        decision = require_decision_node(self.node, "encode_features")
        p = decision.acting if player is None else player
        feats = [0.0] * LEDUC_FEATURE_DIM
        feats[card_rank(decision.hole[p])] = 1.0
        feats[7] = float(p)
        feats[9] = self.bets[p] / 13.0
        feats[10] = self.bets[1 - p] / 13.0
        feats[11] = (self.bets[0] + self.bets[1]) / 26.0
        for idx, a in enumerate(decision.r0_history[:5]):
            feats[12 + idx * 2] = 1.0 if a == ACTION_CALL else 0.0
            feats[12 + idx * 2 + 1] = 1.0 if a == ACTION_RAISE else 0.0
        if isinstance(decision, FlopDecision):
            feats[3 + card_rank(decision.board)] = 1.0
            feats[6] = 1.0 if card_rank(decision.hole[p]) == card_rank(decision.board) else 0.0
            feats[8] = 1.0
            for idx, a in enumerate(decision.r1_history[:5]):
                feats[22 + idx * 2] = 1.0 if a == ACTION_CALL else 0.0
                feats[22 + idx * 2 + 1] = 1.0 if a == ACTION_RAISE else 0.0
        return feats


def initial_state() -> LeducState:
    return LeducState(
        bets=(ANTE, ANTE),
        node=DEAL_HOLE_CHANCE,
    )


def chance_outcomes(state: LeducState) -> list[tuple[int, float, LeducState]]:
    if isinstance(state.node, DealHoleChance):
        outcomes: list[tuple[int, float, LeducState]] = []
        prob = 1.0 / (NUM_CARDS * (NUM_CARDS - 1))
        oid = 0
        for c0 in LEDUC_DECK:
            for c1 in LEDUC_DECK:
                if c0 == c1:
                    continue
                nxt = LeducState(
                    bets=(ANTE, ANTE),
                    node=PreflopDecision(acting=0, hole=(c0, c1), r0_history=()),
                )
                outcomes.append((oid, prob, nxt))
                oid += 1
        return outcomes

    if isinstance(state.node, DealBoardChance):
        hole = state.node.hole
        r0_hist = state.node.r0_history
        rem: list[LeducCard] = [c for c in LEDUC_DECK if c != hole[0] and c != hole[1]]
        prob = 1.0 / len(rem)
        return [
            (
                oid,
                prob,
                LeducState(
                    bets=state.bets,
                    node=FlopDecision(
                        acting=0, hole=hole, board=b, r0_history=r0_hist, r1_history=()
                    ),
                ),
            )
            for oid, b in enumerate(rem)
        ]

    raise ValueError("chance_outcomes called on non-chance state")


def apply_action(state: LeducState, action: LeducAction) -> LeducState:
    decision = require_decision_node(state.node, "apply_action")
    if action not in state.legal_actions():
        raise ValueError(f"Illegal Leduc action {action} in state {state!r}")

    p = decision.acting
    opp: LeducPlayer = 1 if p == 0 else 0
    hole = decision.hole
    if isinstance(decision, FlopDecision):
        r0_hist = decision.r0_history
        r1_hist = (*decision.r1_history, action)
        round_hist = r1_hist
        board = decision.board
        bet_size = BET_SIZES[1]
        fold_node: LeducNode = FlopFoldTerminal(
            winner=opp, hole=hole, board=board, r0_history=r0_hist, r1_history=r1_hist
        )
        round_end_node: LeducNode = ShowdownTerminal(
            hole=hole, board=board, r0_history=r0_hist, r1_history=r1_hist
        )
        next_decision: LeducNode = FlopDecision(
            acting=opp, hole=hole, board=board, r0_history=r0_hist, r1_history=r1_hist
        )
    else:
        r0_hist = (*decision.r0_history, action)
        round_hist = r0_hist
        bet_size = BET_SIZES[0]
        fold_node = PreflopFoldTerminal(winner=opp, hole=hole, r0_history=r0_hist)
        round_end_node = DealBoardChance(hole=hole, r0_history=r0_hist)
        next_decision = PreflopDecision(acting=opp, hole=hole, r0_history=r0_hist)

    if action == ACTION_FOLD:
        return LeducState(
            bets=state.bets,
            node=fold_node,
        )

    b0, b1 = state.bets
    increment = 0 if action == ACTION_CALL else bet_size
    new_bets = (b1 + increment, b1) if p == 0 else (b0, b0 + increment)
    if action == ACTION_CALL:
        round_over = len(round_hist) >= 2 and new_bets[0] == new_bets[1]
        return LeducState(
            bets=new_bets,
            node=round_end_node if round_over else next_decision,
        )

    return LeducState(
        bets=new_bets,
        node=next_decision,
    )
