import fs from "node:fs";
import { actionLikelihoods } from "./blueprint-play.js";
import { ALL_CARD_IDS } from "./cards.js";
import { lookupRingCache, storeRingCache } from "./preflop-search.js";
import { createSeatRanges } from "./river-range-net.js";
import {
  PF_CLASS,
  RANGE_NUM_CARDS,
  RANGE_PREFLOP_CLASSES,
} from "./river-range-features.js";
import { guessLineLikelihoods } from "./river-ranges.js";
import { loadRnadModelFromBuffer } from "./rnad-model.js";
import { applyConcreteActionInPlace, dealInitialState } from "./state.js";
import { at, atF32, atU8 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} Pressure
 * @typedef {import("./river-ranges.js").PreflopRanges} PreflopRanges
 * @typedef {import("./river-ranges.js").EntrySeats} EntrySeats
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 */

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
      const likelihoods = actionLikelihoods(
        RANGE_NET,
        sim,
        rec,
        CLASS_HANDS,
        pressure,
      );
      if (likelihoods) {
        range.set(range.map((w, cls) => w * atF32(likelihoods, cls)));
      }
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
