import fs from "node:fs";
import { ALL_CARD_IDS } from "./cards.js";
import { lookupRingCache, storeRingCache } from "./preflop-search.js";
import { createSeatRanges, mapRecordedActionId } from "./river-range-net.js";
import {
  PF_CLASS,
  RANGE_NUM_CARDS,
  RANGE_PREFLOP_CLASSES,
} from "./river-range-features.js";
import { guessLineLikelihoods } from "./river-ranges.js";
import {
  encodeHistory,
  forwardRnadPolicyLogits,
  loadRnadModelFromBuffer,
  softmax,
} from "./rnad-model.js";
import {
  applyConcreteActionInPlace,
  computeLegalActions,
  dealInitialState,
  perSeat,
} from "./state.js";
import { at, atCard, atF32, atU8 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} Pressure
 * @typedef {import("./river-ranges.js").PreflopRanges} PreflopRanges
 * @typedef {import("./river-ranges.js").EntrySeats} EntrySeats
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 */

/** Keeps hands in the range that the copy wrongly thinks never take an action. */
const LIKELIHOOD_FLOOR = 0.01;
const RANGE_NET = loadRnadModelFromBuffer(
  fs.readFileSync(new URL("./preflop-range-net.rnad", import.meta.url)),
);

/** One hand of each class, and how many hands the class has. */
const CLASS_HANDS = {
  count: RANGE_PREFLOP_CLASSES,
  c0: /** @type {CardId[]} */ ([]),
  c1: /** @type {CardId[]} */ ([]),
  combos: new Float32Array(RANGE_PREFLOP_CLASSES),
};
for (const [i, a] of ALL_CARD_IDS.entries()) {
  for (const b of ALL_CARD_IDS.slice(i + 1)) {
    const cls = atU8(PF_CLASS, a * RANGE_NUM_CARDS + b);
    CLASS_HANDS.c0[cls] = a;
    CLASS_HANDS.c1[cls] = b;
    CLASS_HANDS.combos[cls] = atF32(CLASS_HANDS.combos, cls) + 1;
  }
}

/**
 * How likely each hand is to take the recorded action.
 * @param {NLHEState} sim - Just before the action
 * @param {import("./state.js").ActionRecord} rec
 * @param {Pressure} pressure
 */
function actionLikelihoods(sim, { seat, action }, pressure) {
  const legal = computeLegalActions(sim);
  const takenId = mapRecordedActionId({ action }, legal);
  const taken = legal.findIndex(({ actionId }) => actionId === takenId);
  // The blueprint never takes this action, so it cannot tell who would.
  if (taken < 0) return new Float32Array(CLASS_HANDS.count).fill(1);
  const history = encodeHistory(RANGE_NET, sim);
  return Float32Array.from(CLASS_HANDS.c0, (c0, cls) => {
    /** @type {import("./state.js").HoleCards} */
    const hand = [c0, atCard(CLASS_HANDS.c1, cls)];
    const hole = perSeat(sim, (other) =>
      other === seat ? hand : sim.hole[other],
    );
    const seen = { ...sim, hole };
    const logits = forwardRnadPolicyLogits(
      RANGE_NET,
      seen,
      legal,
      pressure,
      history,
    );
    const probs = softmax(
      Float32Array.from(legal, ({ actionId }) => atF32(logits, actionId)),
    );
    return LIKELIHOOD_FLOOR + (1 - LIKELIHOOD_FLOOR) * atF32(probs, taken);
  });
}

/**
 * The hands our own blueprint would have reached the flop with.
 * @param {NLHEState} state
 * @param {EntrySeats} seats
 * @param {Pressure} pressure
 */
function replayBlueprintRanges(state, seats, pressure) {
  const { button, initialStacks, hole, board } = state;
  const sim = dealInitialState(button, initialStacks, hole, board);
  const { ranges, rangeBySeat } = createSeatRanges(seats, CLASS_HANDS.count);
  for (const rec of state.history.filter(({ street }) => street === 0)) {
    const range = rangeBySeat.get(rec.seat);
    if (range) {
      const likelihoods = actionLikelihoods(sim, rec, pressure);
      range.set(range.map((weight, cls) => weight * atF32(likelihoods, cls)));
    }
    applyConcreteActionInPlace(sim, rec.action);
  }
  return ranges;
}

/** @param {Float32Array} range */
function perDealtHand(range) {
  const total = range.reduce(
    (sum, weight, cls) => sum + weight * atF32(CLASS_HANDS.combos, cls),
    0,
  );
  return range.map((weight) => weight / total);
}

/**
 * A player knows how its own blueprint plays. Others may play differently, and
 * a second guess hedges against that.
 * @param {NLHEState} state
 * @param {EntrySeats} seats
 * @param {Pressure} pressure
 */
function solvePreflopRanges(state, seats, pressure) {
  const own = replayBlueprintRanges(state, seats, pressure).map(perDealtHand);
  const span = /** @type {const} */ ({ from: 0, until: 1 });
  const guessed = guessLineLikelihoods(state, CLASS_HANDS, seats, span);
  const hedged = guessed.map((guess, i) => {
    const second = perDealtHand(guess);
    return at(own, i).map((weight, cls) => (weight + atF32(second, cls)) / 2);
  });
  return new Map(
    seats.map((viewer) => {
      const { ranges } = createSeatRanges(seats, CLASS_HANDS.count);
      ranges.forEach((range, i) => {
        range.set(at(seats[i] === viewer ? own : hedged, i));
      });
      return [viewer, ranges];
    }),
  );
}

/** @type {WeakMap<object, { ring: Array<{ key: string, seenBy: Map<SeatIndex, PreflopRanges> } | undefined>, cursor: number }>} */
const CACHE = new WeakMap();

/**
 * What `viewer` should expect each player to have brought to the flop.
 * @param {NLHEState} state
 * @param {EntrySeats} seats
 * @param {SeatIndex} viewer - One of `seats`
 * @param {Pressure} pressure
 * @returns {PreflopRanges}
 */
export function estimatePreflopRanges(state, seats, viewer, pressure) {
  const preflop = state.history.filter(({ street }) => street === 0);
  const { button, initialStacks } = state;
  const key = JSON.stringify([seats, button, initialStacks, pressure, preflop]);
  let cached = lookupRingCache(CACHE, RANGE_NET, key);
  if (!cached) {
    cached = { key, seenBy: solvePreflopRanges(state, seats, pressure) };
    storeRingCache(CACHE, RANGE_NET, cached);
  }
  return /** @type {PreflopRanges} */ (cached.seenBy.get(viewer));
}
