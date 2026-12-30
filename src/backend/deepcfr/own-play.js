import { lookupRingCache, storeRingCache } from "./preflop-search.js";
import { mapRecordedActionId } from "./river-range-net.js";
import { knownActionWeight } from "./river-search.js";
import { rewindToAction } from "./replay.js";
import { VISIBLE_BOARD_CARDS } from "./state.js";
import { atF32 } from "./at.js";

/**
 * @typedef {import("./river-search.js").SolvedDecision} SolvedDecision
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} Pressure
 * @typedef {(state: NLHEState, legal: LegalAction[]) => SolvedDecision | undefined} Decide
 * @typedef {(state: NLHEState, street: 1 | 2, actionIdx: number) => Float32Array | undefined} OwnPlay
 */

/** Every bot at several tables fits, with a few decisions each. */
const REMEMBERED_DECISIONS = 128;
const CACHE_OWNER = {};
/** @type {WeakMap<object, { ring: Array<{ key: string, solved: SolvedDecision | undefined } | undefined>, cursor: number }>} */
const DECISIONS = new WeakMap();

/** @param {NLHEState} state @param {Pressure} pressure */
function decisionKey({ button, initialStacks, history, ...state }, pressure) {
  const { phase, hole, street } = state;
  const { actingSeat } =
    /** @type {Extract<NLHEState["phase"], { kind: "active" }>} */ (phase);
  const board = state.board.slice(0, VISIBLE_BOARD_CARDS[street]);
  const table = [button, initialStacks, history, pressure];
  return JSON.stringify([actingSeat, hole[actingSeat], board, table]);
}

/**
 * Solves each decision once, so that later streets can look up what it was.
 * @param {NLHEState} state
 * @param {Pressure} pressure
 * @param {() => SolvedDecision | undefined} decide
 */
export function rememberDecision(state, pressure, decide) {
  const key = decisionKey(state, pressure);
  let known = lookupRingCache(DECISIONS, CACHE_OWNER, key);
  if (!known) {
    known = { key, solved: decide() };
    storeRingCache(DECISIONS, CACHE_OWNER, known, REMEMBERED_DECISIONS);
  }
  return known.solved;
}

/**
 * How often the player to act would have taken one of its earlier actions with
 * each hand. A player knows this, because the same search decides every time.
 * @param {Decide} decide
 * @returns {OwnPlay}
 */
export function recallOwnPlay(decide) {
  return (state, street, actionIdx) => {
    const past = rewindToAction(state, street, actionIdx);
    const solved = decide(past.sim, past.legal);
    if (!solved) return undefined;
    const { legal, handPlay } = solved;
    const takenId = mapRecordedActionId(past.rec, legal);
    const taken = legal.findIndex(({ actionId }) => actionId === takenId);
    if (taken < 0) return undefined;
    const count = handPlay.length / legal.length;
    return Float32Array.from({ length: count }, (_, hand) =>
      knownActionWeight(atF32(handPlay, taken * count + hand), legal.length),
    );
  };
}
