import * as Seat from "./poker/seat.js";
import * as HandHistory from "./poker/hand-history/index.js";
import { buildEngineRequest } from "./bot-table.js";
import { parseCard } from "./deepcfr/cards.js";
import { buildHandState } from "./deepcfr/request.js";
import {
  enumerateCombosForBoard,
  estimateSeatRange,
} from "./deepcfr/river-ranges.js";
import { at } from "./deepcfr/at.js";
import { HAND_ORDER, handClassCombinations } from "../shared/hand-classes.js";
import { fractionToPercentage, percentage } from "../shared/percentage.js";

/**
 * @typedef {import("./poker/game.js").Game} Game
 * @typedef {import("./poker/seat-index.js").SeatIndex} SeatIndex
 * @typedef {import("./poker/deck.js").Card} Card
 * @typedef {import("./poker/types.js").Cents} Cents
 * @typedef {import("./deepcfr/cards.js").CardId} CardId
 * @typedef {import("./deepcfr/river-range-net.js").ComboPairs} ComboPairs
 * @typedef {import("./deepcfr/state.js").SeatIndex} DeepCfrSeatIndex
 * @typedef {import("./deepcfr/state.js").SixCents} SixCents
 * @typedef {import("./learn-types.js").HandClass} HandClass
 * @typedef {import("../shared/percentage.js").Percentage} Percentage
 * @typedef {"BTN" | "SB" | "BB" | "UTG" | "UTG+1" | "CO"} TablePosition
 * @typedef {"preflop" | "flop" | "turn" | "river"} RangeStreet
 * @typedef {"check" | "call" | "bet" | "raise"} RangeActionKind
 * @typedef {{ street: RangeStreet, action: "check" } | { street: RangeStreet, action: "call" | "bet" | "raise", amount: Cents, isAllIn?: boolean }} BotRangeAction
 * @typedef {{ cards: [Card, Card], probability: Percentage }} BotRangeCombo
 * @typedef {{ probability: Percentage, combinations: number, blockedCombinations: number, combos?: BotRangeCombo[] }} BotRangeHand
 * @typedef {{ seat: SeatIndex, playerName: string, position: TablePosition, street: RangeStreet, actions: BotRangeAction[], hands: Record<HandClass, BotRangeHand> }} BotOpponentRange
 */

const RANKS = "23456789TJQKA";
const SUITS = "cdhs";
/** @type {readonly TablePosition[]} */
const POSITIONS = ["BTN", "SB", "BB", "UTG", "UTG+1", "CO"];
/** @type {Record<number, RangeStreet>} */
const STREET_BY_BOARD = { 0: "preflop", 3: "flop", 4: "turn", 5: "river" };
/** @type {Partial<Record<string, RangeActionKind>>} */
const ACTION_KINDS = {
  Check: "check",
  Call: "call",
  Bet: "bet",
  Raise: "raise",
};
const DISPLAY_FLOOR = 1e-4;
const CUTOFF_RATIO = 0.02;

/** @param {CardId} c @returns {Card} */
function toCard(c) {
  return /** @type {Card} */ (RANKS.charAt(c >> 2) + SUITS.charAt(c & 3));
}

/** @param {CardId} a @param {CardId} b @returns {HandClass} */
function toHandClass(a, b) {
  const r =
    RANKS.charAt(Math.max(a >> 2, b >> 2)) +
    RANKS.charAt(Math.min(a >> 2, b >> 2));
  return /** @type {HandClass} */ (
    a >> 2 === b >> 2 ? r : r + ((a & 3) === (b & 3) ? "s" : "o")
  );
}

/** @param {string} gameId @param {string} playerId @returns {BotRangeAction[]} */
function collectSeatActions(gameId, playerId) {
  /** @type {BotRangeAction[]} */
  const out = [];
  for (const rec of HandHistory.getRecorder(gameId).actions) {
    if (rec.player_id !== playerId) continue;
    const action = ACTION_KINDS[rec.action];
    if (!action) continue;
    const street = /** @type {RangeStreet} */ (
      /** @type {string} */ (rec.street).toLowerCase()
    );
    if (action === "check") {
      out.push({ street, action });
      continue;
    }
    out.push({
      street,
      action,
      amount: /** @type {Cents} */ (rec.amount),
      ...(rec.is_allin ? { isAllIn: true } : {}),
    });
  }
  return out;
}

/** @param {ComboPairs} combos @param {Float32Array} weights @param {ReadonlySet<CardId>} blocked */
function scanLiveCombos(combos, weights, blocked) {
  let maxW = 0;
  /** @type {Map<HandClass, number>} */
  const available = new Map();
  for (let i = 0; i < combos.count; i += 1) {
    const a = at(combos.c0, i);
    const b = at(combos.c1, i);
    if (blocked.has(a) || blocked.has(b)) continue;
    maxW = Math.max(maxW, at(weights, i));
    const cls = toHandClass(a, b);
    available.set(cls, (available.get(cls) ?? 0) + 1);
  }
  return { maxW, available };
}

/**
 * @param {ReadonlyMap<HandClass, number>} available
 * @param {ReadonlyMap<HandClass, number>} byClass
 * @param {ReadonlyMap<HandClass, Array<{ cards: [Card, Card], weight: number }>>} byCombo
 * @param {number} total
 */
function buildHandMap(available, byClass, byCombo, total) {
  return /** @type {Record<HandClass, BotRangeHand>} */ (
    Object.fromEntries(
      HAND_ORDER.map((h) => {
        const combinations = available.get(h) ?? 0;
        const blockedCombinations = handClassCombinations(h) - combinations;
        const w = byClass.get(h) ?? 0;
        const probability = w ? fractionToPercentage(w / total) : percentage(0);
        const raw = byCombo.get(h);
        const combos = raw
          ? raw
              .sort((x, y) => y.weight - x.weight)
              .map((c) => ({
                cards: c.cards,
                probability: fractionToPercentage(c.weight / total),
              }))
          : undefined;
        return [
          h,
          {
            probability,
            combinations,
            blockedCombinations,
            ...(combos ? { combos } : {}),
          },
        ];
      }),
    )
  );
}

/** @param {ComboPairs} combos @param {Float32Array} weights @param {ReadonlySet<CardId>} blocked @param {boolean} includeCombos */
function toHandClassRange(combos, weights, blocked, includeCombos) {
  const { maxW, available } = scanLiveCombos(combos, weights, blocked);
  const cutoff = maxW * CUTOFF_RATIO;
  let total = 0;
  /** @type {Map<HandClass, number>} */
  const byClass = new Map();
  /** @type {Map<HandClass, Array<{ cards: [Card, Card], weight: number }>>} */
  const byCombo = new Map();
  for (let i = 0; i < combos.count; i += 1) {
    const a = at(combos.c0, i);
    const b = at(combos.c1, i);
    const w = at(weights, i);
    if (blocked.has(a) || blocked.has(b) || w < cutoff) continue;
    total += w;
    const cls = toHandClass(a, b);
    byClass.set(cls, (byClass.get(cls) ?? 0) + w);
    if (includeCombos) {
      const list = byCombo.get(cls) ?? [];
      list.push({ cards: [toCard(b), toCard(a)], weight: w });
      byCombo.set(cls, list);
    }
  }
  return buildHandMap(available, byClass, byCombo, total);
}

/** @param {Game} game @param {SeatIndex} target @param {SeatIndex} learner @returns {BotOpponentRange} */
export function estimateBotOpponentRange(game, target, learner) {
  const req = buildEngineRequest(game, learner);
  const board = req.board.map(parseCard);
  const blocked = req.hole.map(parseCard);
  const street = /** @type {RangeStreet} */ (STREET_BY_BOARD[board.length]);
  const state = buildHandState({
    button: /** @type {DeepCfrSeatIndex} */ (req.button),
    stacks: /** @type {SixCents} */ (req.stacks),
    board,
    blocked,
    actions: req.actions.map((a) =>
      a.type === "raise"
        ? /** @type {const} */ ({ kind: "raise", to: a.to })
        : /** @type {const} */ ({ kind: a.type }),
    ),
  });
  const combos = enumerateCombosForBoard(board);
  const weights = estimateSeatRange(
    state,
    combos,
    /** @type {DeepCfrSeatIndex} */ (target),
    DISPLAY_FLOOR,
  );
  const targetSeat = Seat.occupiedAt(game.seats, target);
  return {
    seat: target,
    playerName: /** @type {string} */ (targetSeat.player.name),
    position: /** @type {TablePosition} */ (
      POSITIONS[(target - game.button + 6) % 6]
    ),
    street,
    actions: collectSeatActions(game.id, targetSeat.player.id),
    hands: toHandClassRange(
      combos,
      weights,
      new Set(blocked),
      street !== "preflop",
    ),
  };
}
