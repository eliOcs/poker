import * as Seat from "./poker/seat.js";
import { buildEngineRequest } from "./bot-table.js";
import { ALL_CARD_IDS, parseCard } from "./deepcfr/cards.js";
import { buildHandState } from "./deepcfr/request.js";
import { estimateDistilledSeatRange } from "./deepcfr/river-range-net.js";
import { at } from "./deepcfr/at.js";
import { HAND_ORDER } from "../shared/hand-classes.js";
import { fractionToPercentage, percentage } from "../shared/percentage.js";

/**
 * @typedef {import("./poker/game.js").Game} Game
 * @typedef {import("./poker/seat-index.js").SeatIndex} SeatIndex
 * @typedef {import("./deepcfr/cards.js").CardId} CardId
 * @typedef {import("./deepcfr/state.js").SeatIndex} DeepCfrSeatIndex
 * @typedef {import("./deepcfr/state.js").SixCents} SixCents
 * @typedef {import("./learn-types.js").HandClass} HandClass
 * @typedef {import("../shared/percentage.js").Percentage} Percentage
 * @typedef {"BTN" | "SB" | "BB" | "UTG" | "UTG+1" | "CO"} TablePosition
 * @typedef {{ seat: SeatIndex, playerName: string, position: TablePosition, hands: Record<HandClass, { probability: Percentage }> }} BotOpponentRange
 */

const RANKS = "23456789TJQKA";
/** @type {readonly TablePosition[]} */
const POSITIONS = ["BTN", "SB", "BB", "UTG", "UTG+1", "CO"];
const DISPLAY_FLOOR = 1e-4;
const CUTOFF_RATIO = 0.02;

/** @param {CardId} a @param {CardId} b @returns {HandClass} */
function toHandClass(a, b) {
  const r =
    RANKS.charAt(Math.max(a >> 2, b >> 2)) +
    RANKS.charAt(Math.min(a >> 2, b >> 2));
  return /** @type {HandClass} */ (
    a >> 2 === b >> 2 ? r : r + ((a & 3) === (b & 3) ? "s" : "o")
  );
}

/** @param {ReadonlySet<CardId>} dead */
function liveCombos(dead) {
  const live = ALL_CARD_IDS.filter((c) => !dead.has(c));
  const c0 = /** @type {CardId[]} */ ([]);
  const c1 = /** @type {CardId[]} */ ([]);
  for (let i = 0; i < live.length; i += 1)
    for (let j = i + 1; j < live.length; j += 1) {
      c0.push(at(live, i));
      c1.push(at(live, j));
    }
  return { count: c0.length, c0, c1 };
}

/** @param {{ count: number, c0: readonly CardId[], c1: readonly CardId[] }} combos @param {Float32Array} weights */
function toHandClassRange(combos, weights) {
  let maxW = 0;
  for (let i = 0; i < combos.count; i += 1)
    maxW = Math.max(maxW, at(weights, i));
  const cutoff = maxW * CUTOFF_RATIO;
  let total = 0;
  /** @type {Map<HandClass, number>} */
  const byClass = new Map();
  for (let i = 0; i < combos.count; i += 1) {
    const w = at(weights, i);
    if (w < cutoff) continue;
    total += w;
    const cls = toHandClass(at(combos.c0, i), at(combos.c1, i));
    byClass.set(cls, (byClass.get(cls) ?? 0) + w);
  }
  return /** @type {Record<HandClass, { probability: Percentage }>} */ (
    Object.fromEntries(
      HAND_ORDER.map((h) => {
        const w = byClass.get(h) ?? 0;
        return [
          h,
          { probability: w ? fractionToPercentage(w / total) : percentage(0) },
        ];
      }),
    )
  );
}

/** @param {Game} game @param {SeatIndex} target @param {SeatIndex} learner @returns {BotOpponentRange} */
export function estimateBotOpponentRange(game, target, learner) {
  const req = buildEngineRequest(game, learner);
  const board = req.board.map(parseCard);
  const blocked = req.hole.map(parseCard);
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
  const combos = liveCombos(new Set([...board, ...blocked]));
  const weights = estimateDistilledSeatRange(
    state,
    combos,
    /** @type {DeepCfrSeatIndex} */ (target),
    DISPLAY_FLOOR,
  );
  return {
    seat: target,
    playerName: /** @type {string} */ (
      Seat.occupiedAt(game.seats, target).player.name
    ),
    position: /** @type {TablePosition} */ (
      POSITIONS[(target - game.button + 6) % 6]
    ),
    hands: toHandClassRange(combos, weights),
  };
}
