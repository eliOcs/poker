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
 * @typedef {{ open: ActionRecord, openTo: number, before: ActionRecord[], answers: ActionRecord[] }} ReraisedOpen
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} Pressure
 */

/** @param {NLHEState} state - Not over yet */
function actingSeatOf({ phase }) {
  return /** @type {Extract<NLHEState["phase"], { kind: "active" }>} */ (phase)
    .actingSeat;
}

/**
 * Splits off the first raise if the player to act made it, only the big blind
 * is left against it, and that player has raised it again. Nobody else may have
 * called or raised before folding. The small blind is left out: it acts first
 * after the flop, unlike other openers.
 * @param {NLHEState} state
 * @returns {ReraisedOpen | undefined}
 */
function findReraisedOpen(state) {
  const { history, seats, sbSeat, bbSeat } = state;
  const opener = actingSeatOf(state);
  const openIdx = history.findIndex(({ action }) => action.kind !== "fold");
  const open = history[openIdx];
  if (open?.seat !== opener || open.action.kind !== "raise") return undefined;
  const live = seats.filter(({ kind }) => kind !== "folded").length;
  if (opener === sbSeat || live !== 2 || seats[bbSeat].kind === "folded") {
    return undefined;
  }
  const answers = history
    .slice(openIdx + 1)
    .filter(({ action }) => action.kind !== "fold");
  if (answers.some(({ seat }) => seat !== opener && seat !== bbSeat)) {
    return undefined;
  }
  return {
    open,
    openTo: open.action.to,
    before: history.slice(0, openIdx),
    answers,
  };
}

/** @param {number[]} values */
const sum = (values) => values.reduce((total, value) => total + value, 0);

/** @type {WeakMap<object, { ring: Array<{ key: string, start: PfStart } | undefined>, cursor: number }>} */
const STARTS = new WeakMap();

/** @param {NLHEState} state @param {ActionRecord} open @param {ActionRecord[]} before @param {Pressure} pressure */
function openingHands(state, open, before, pressure) {
  const { button, initialStacks, hole, board } = state;
  const sim = dealInitialState(button, initialStacks, hole, board);
  for (const { action } of before) applyConcreteActionInPlace(sim, action);
  const opens = /** @type {Float32Array} */ (
    actionLikelihoods(RANGE_NET, sim, open, CLASS_HANDS, pressure)
  );
  return PF_UNI_MASS.map((mass, cls) => mass * atF32(opens, cls));
}

/** @param {NLHEState} state @param {ReraisedOpen} line @param {number} openBb @param {Pressure} pressure */
function startAfterOpen(state, { open, before }, openBb, pressure) {
  const { button, initialStacks, totalBets, bbSeat, bigBlind } = state;
  const key = JSON.stringify([
    ...[button, initialStacks, open.seat, openBb, pressure],
  ]);
  const known = lookupRingCache(STARTS, RANGE_NET, key);
  if (known) return known.start;
  const dead = seatsOf(state)
    .filter((seat) => seat !== open.seat && seat !== bbSeat)
    .map((seat) => totalBets[seat]);
  /** @type {PfStart} */
  const start = {
    key,
    root: { actor: 0, c0: 1, c1: openBb, raises: 1, bbOpt: false, histIdx: 0 },
    deadBb: sum(dead) / bigBlind,
    ranges: [PF_UNI_MASS, openingHands(state, open, before, pressure)],
  };
  storeRingCache(STARTS, RANGE_NET, { key, start });
  return start;
}

/**
 * How a player who raised first should answer the big blind's re-raise, for any
 * class of hand. The blueprint folds too often there, because it seldom meets a
 * bluff in training.
 * @param {NLHEState} state - Before the flop
 * @param {LegalAction[]} legal
 * @param {Pressure} pressure
 */
export function solveReraisedOpener(state, legal, pressure) {
  const line = chipsKeepFaceValue(pressure) && findReraisedOpen(state);
  if (!line) return undefined;
  const { bbSeat, bigBlind, initialStacks, seats } = state;
  const effStackBb =
    Math.min(initialStacks[line.open.seat], initialStacks[bbSeat]) / bigBlind;
  const openBb = Math.min(line.openTo / bigBlind, effStackBb);
  const start = startAfterOpen(state, line, openBb, pressure);
  const history = toPfHistory(line.answers, bigBlind, effStackBb);
  const choices =
    seats[bbSeat].kind === "allIn"
      ? legal.filter(({ kind }) => kind !== "raise")
      : legal;
  return solvePreflopPlay({ start, effStackBb, history }, choices, bigBlind);
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Pressure} pressure @returns {Float32Array | undefined} */
export function refineReraisedOpener(state, legal, pressure) {
  const [h0, h1] = state.hole[actingSeatOf(state)];
  const play = solveReraisedOpener(state, legal, pressure);
  return play?.(atU8(PF_CLASS, h0 * RANGE_NUM_CARDS + h1));
}
