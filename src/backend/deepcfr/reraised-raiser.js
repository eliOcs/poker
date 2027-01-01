import { actionLikelihoods } from "./blueprint-play.js";
import { PF_UNI_MASS } from "./preflop-cfv-net.js";
import { CLASS_HANDS, RANGE_NET } from "./preflop-range-net.js";
import { solvePreflopPlay, toPfHistory } from "./preflop-search.js";
import { chipsKeepFaceValue } from "./prize-money.js";
import { lookupRingCache, storeRingCache } from "./ring-cache.js";
import { PF_CLASS, RANGE_NUM_CARDS } from "./river-range-features.js";
import {
  applyConcreteActionInPlace,
  dealInitialState,
  seatsOf,
} from "./state.js";
import { atF32, atU8 } from "./at.js";

/**
 * @typedef {import("./preflop-search.js").PfStart} PfStart
 * @typedef {import("./state.js").ActionRecord} ActionRecord
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {{ own: ActionRecord, rival: SeatIndex, before: ActionRecord[], answers: ActionRecord[] }} ReraisedRaise
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} Pressure
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 */

/** @param {NLHEState} state - Not over yet */
function actingSeatOf({ phase }) {
  return /** @type {Extract<NLHEState["phase"], { kind: "active" }>} */ (phase)
    .actingSeat;
}

/**
 * Splits off the first raise of the player to act, if only one other player has
 * put in chips since, and everybody else has folded.
 * @param {NLHEState} state
 * @returns {ReraisedRaise | undefined}
 */
function findReraisedRaise(state) {
  const { history, seats } = state;
  const raiser = actingSeatOf(state);
  const ownIdx = history.findIndex(
    ({ seat, action }) => seat === raiser && action.kind === "raise",
  );
  const own = history[ownIdx];
  const live = seats.filter(({ kind }) => kind !== "folded").length;
  if (!own || live !== 2) return undefined;
  const answers = history
    .slice(ownIdx + 1)
    .filter(({ action }) => action.kind !== "fold");
  const rival = answers.find(({ seat }) => seat !== raiser)?.seat;
  const others = answers.filter(
    ({ seat }) => seat !== raiser && seat !== rival,
  );
  if (rival === undefined || others.length > 0) return undefined;
  return { own, rival, before: history.slice(0, ownIdx), answers };
}

/** @param {Float32Array} range */
function toShares(range) {
  const total = range.reduce((sum, mass) => sum + mass, 0);
  return range.map((mass) => mass / total);
}

/** The blinds come first, as after the flop. @param {NLHEState} state @param {SeatIndex} a @param {SeatIndex} b @returns {[SeatIndex, SeatIndex]} */
function inPostflopOrder({ button, numSeats }, a, b) {
  const place = (/** @type {SeatIndex} */ seat) =>
    (seat - button - 1 + numSeats) % numSeats;
  return place(a) < place(b) ? [a, b] : [b, a];
}

/**
 * What a player holds and has bet after a line.
 * @param {NLHEState} state
 * @param {SeatIndex} seat
 * @param {ActionRecord[]} line
 * @param {Pressure} pressure
 */
function replayPlayer(state, seat, line, pressure) {
  const { button, initialStacks, hole, board } = state;
  const sim = dealInitialState(button, initialStacks, hole, board);
  let hands = PF_UNI_MASS;
  for (const rec of line) {
    const likelihoods =
      rec.seat === seat
        ? actionLikelihoods(RANGE_NET, sim, rec, CLASS_HANDS, pressure)
        : undefined;
    if (likelihoods) {
      hands = hands.map((mass, cls) => mass * atF32(likelihoods, cls));
    }
    applyConcreteActionInPlace(sim, rec.action);
  }
  return { hands: toShares(hands), bet: sim.streetBets[seat] };
}

/** @type {WeakMap<object, { ring: Array<{ key: string, start: PfStart } | undefined>, cursor: number }>} */
const STARTS = new WeakMap();

/** @param {NLHEState} state @param {ReraisedRaise} raise @param {number} effStackBb @param {Pressure} pressure @returns {PfStart} */
function startAfterRaise(state, { own, rival, before }, effStackBb, pressure) {
  const { button, initialStacks, totalBets, bigBlind } = state;
  const line = [...before, own];
  const key = JSON.stringify([button, initialStacks, line, rival, pressure]);
  const known = lookupRingCache(STARTS, RANGE_NET, key);
  if (known) return known.start;
  const players = inPostflopOrder(state, own.seat, rival);
  const first = replayPlayer(state, players[0], line, pressure);
  const last = replayPlayer(state, players[1], line, pressure);
  const dead = seatsOf(state)
    .filter((seat) => !players.includes(seat))
    .map((seat) => totalBets[seat])
    .reduce((sum, bet) => sum + bet, 0);
  /** @type {PfStart} */
  const start = {
    key,
    root: {
      actor: players[0] === rival ? 0 : 1,
      c0: Math.min(first.bet / bigBlind, effStackBb),
      c1: Math.min(last.bet / bigBlind, effStackBb),
      raises: line.filter(({ action }) => action.kind === "raise").length,
      bbOpt: false,
      histIdx: 0,
    },
    deadBb: dead / bigBlind,
    ranges: [first.hands, last.hands],
  };
  storeRingCache(STARTS, RANGE_NET, { key, start });
  return start;
}

/**
 * How a player who raised should answer a re-raise once the two of them are
 * alone, for any class of hand. The blueprint folds too often there, because it
 * seldom meets a bluff in training.
 * @param {NLHEState} state - Before the flop
 * @param {LegalAction[]} legal
 * @param {Pressure} pressure
 */
export function solveReraisedRaiser(state, legal, pressure) {
  const raise = chipsKeepFaceValue(pressure) && findReraisedRaise(state);
  if (!raise) return undefined;
  const { bigBlind, initialStacks, seats } = state;
  const { own, rival, answers } = raise;
  const effStackBb =
    Math.min(initialStacks[own.seat], initialStacks[rival]) / bigBlind;
  const start = startAfterRaise(state, raise, effStackBb, pressure);
  const history = toPfHistory(answers, bigBlind, effStackBb);
  const choices =
    seats[rival].kind === "allIn"
      ? legal.filter(({ kind }) => kind !== "raise")
      : legal;
  return solvePreflopPlay({ start, effStackBb, history }, choices, bigBlind);
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Pressure} pressure @returns {Float32Array | undefined} */
export function refineReraisedRaiser(state, legal, pressure) {
  const [h0, h1] = state.hole[actingSeatOf(state)];
  const play = solveReraisedRaiser(state, legal, pressure);
  return play?.(atU8(PF_CLASS, h0 * RANGE_NUM_CARDS + h1));
}
