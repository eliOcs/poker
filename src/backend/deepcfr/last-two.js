import { actionLikelihoods } from "./blueprint-play.js";
import { PF_UNI_MASS } from "./preflop-cfv-net.js";
import { CLASS_HANDS, RANGE_NET } from "./preflop-range-net.js";
import { prizesBetween } from "./preflop-prizes.js";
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
 * @typedef {{ raise: ActionRecord, rival: SeatIndex, before: ActionRecord[], answers: ActionRecord[] }} AnsweredRaise
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./prize-money.js").Stakes} Stakes
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 */

/** @param {NLHEState} state - Not over yet */
function actingSeatOf({ phase }) {
  return /** @type {Extract<NLHEState["phase"], { kind: "active" }>} */ (phase)
    .actingSeat;
}

/**
 * Splits a hand at a raise, if the raiser and one rival are the only ones who
 * have put in chips since, and everybody else has folded.
 * @param {NLHEState} state
 * @param {number} raiseIdx
 * @returns {AnsweredRaise | undefined}
 */
function splitAtRaise(state, raiseIdx) {
  const { history, seats } = state;
  const raise = history[raiseIdx];
  const live = seatsOf(state).filter((seat) => seats[seat].kind !== "folded");
  if (!raise || live.length !== 2) return undefined;
  const rival = live.find((seat) => seat !== raise.seat);
  const answers = history
    .slice(raiseIdx + 1)
    .filter(({ action }) => action.kind !== "fold");
  const others = answers.filter(({ seat }) => !live.includes(seat));
  if (rival === undefined || others.length > 0) return undefined;
  return { raise, rival, before: history.slice(0, raiseIdx), answers };
}

/**
 * The raise that the last two players solve from. The player to act solves from
 * its own first raise, because the re-raiser bluffs more in a solve than in the
 * blueprint. For prizes, a player left alone against the opening raise solves
 * its answer too.
 * @param {NLHEState} state
 * @param {boolean} isChipGame
 */
function findSolvedRaise(state, isChipGame) {
  const { history } = state;
  const actor = actingSeatOf(state);
  const opening = history.findIndex(({ action }) => action.kind === "raise");
  const answers = history.slice(opening + 1).map(({ action }) => action.kind);
  const firstAnswer = answers.findIndex((kind) => kind !== "fold");
  const wasLeftAlone =
    firstAnswer < 0 || !answers.slice(firstAnswer).includes("fold");
  if (!isChipGame && wasLeftAlone) return splitAtRaise(state, opening);
  const own = history.findIndex(
    ({ seat, action }) => seat === actor && action.kind === "raise",
  );
  return splitAtRaise(state, own);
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
 * @param {Stakes} stakes
 */
function replayPlayer(state, seat, line, stakes) {
  const { button, initialStacks, hole, board } = state;
  const sim = dealInitialState(button, initialStacks, hole, board);
  let hands = PF_UNI_MASS;
  for (const rec of line) {
    const likelihoods =
      rec.seat === seat
        ? actionLikelihoods(RANGE_NET, sim, rec, CLASS_HANDS, stakes.pressure)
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

/** @param {NLHEState} state @param {AnsweredRaise} split @param {number} effStackBb @param {Stakes} stakes @returns {PfStart} */
function startAfterRaise(state, { raise, rival, before }, effStackBb, stakes) {
  const { button, initialStacks, totalBets, bigBlind } = state;
  const line = [...before, raise];
  const key = JSON.stringify([button, initialStacks, line, rival, stakes]);
  const known = lookupRingCache(STARTS, RANGE_NET, key);
  if (known) return known.start;
  const players = inPostflopOrder(state, raise.seat, rival);
  const first = replayPlayer(state, players[0], line, stakes);
  const last = replayPlayer(state, players[1], line, stakes);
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
    prizes:
      stakes.tournament && !chipsKeepFaceValue(stakes)
        ? prizesBetween(state, players, stakes.tournament)
        : undefined,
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
 * @param {Stakes} stakes
 */
export function solveLastTwo(state, legal, stakes) {
  const split = findSolvedRaise(state, chipsKeepFaceValue(stakes));
  if (!split) return undefined;
  const { bigBlind, initialStacks, seats } = state;
  const { raise, rival, answers } = split;
  const effStackBb =
    Math.min(initialStacks[raise.seat], initialStacks[rival]) / bigBlind;
  const start = startAfterRaise(state, split, effStackBb, stakes);
  const history = toPfHistory(answers, bigBlind, effStackBb);
  const opponent = actingSeatOf(state) === rival ? raise.seat : rival;
  const choices =
    seats[opponent].kind === "allIn"
      ? legal.filter(({ kind }) => kind !== "raise")
      : legal;
  return solvePreflopPlay({ start, effStackBb, history }, choices, bigBlind);
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Stakes} stakes @returns {Float32Array | undefined} */
export function refineLastTwo(state, legal, stakes) {
  const [h0, h1] = state.hole[actingSeatOf(state)];
  const play = solveLastTwo(state, legal, stakes);
  return play?.(atU8(PF_CLASS, h0 * RANGE_NUM_CARDS + h1));
}
