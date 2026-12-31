import { actionLikelihoods, withLikelihoodFloor } from "./blueprint-play.js";
import { CLASS_HANDS, RANGE_NET } from "./preflop-range-net.js";
import { lookupRingCache, storeRingCache } from "./ring-cache.js";
import { solveReraisedOpener } from "./reraised-opener.js";
import { createSeatRanges, mapRecordedActionId } from "./river-range-net.js";
import { guessLineLikelihoods } from "./river-ranges.js";
import {
  applyConcreteActionInPlace,
  computeLegalActions,
  dealInitialState,
} from "./state.js";
import { at, atF32 } from "./at.js";

/**
 * @typedef {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} Pressure
 * @typedef {import("./river-ranges.js").PreflopRanges} PreflopRanges
 * @typedef {import("./river-ranges.js").EntrySeats} EntrySeats
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 */

/** How likely our search is to take the recorded action, where it plays instead of the blueprint. @param {NLHEState} sim @param {import("./state.js").ActionRecord} rec @param {Pressure} pressure */
function solvedLikelihoods(sim, rec, pressure) {
  const legal = computeLegalActions(sim);
  const play = solveReraisedOpener(sim, legal, pressure);
  const taken = mapRecordedActionId(rec, legal);
  if (!play || taken === undefined) return undefined;
  return Float32Array.from({ length: CLASS_HANDS.count }, (_, cls) => {
    const probs = /** @type {Float32Array} */ (play(cls));
    return withLikelihoodFloor(atF32(probs, taken));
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
      const likelihoods =
        solvedLikelihoods(sim, rec, pressure) ??
        actionLikelihoods(RANGE_NET, sim, rec, CLASS_HANDS, pressure);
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
