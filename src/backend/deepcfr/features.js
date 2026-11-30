import {
  CAT_HIGH_CARD,
  CAT_ONE_PAIR,
  CAT_STRAIGHT_FLUSH,
  canonicalizeCards,
  computeHandStrengthPct,
  evaluateHand5to7,
} from "./cards.js";
import { lookupPreflopEquities } from "./preflop-equity.js";
import {
  NUM_SEATS,
  SEAT_INDICES,
  VISIBLE_BOARD_CARDS,
  seatAtOffset,
  seatStack,
} from "./state.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./cards.js").SevenEncodedCards} SevenEncodedCards
 * @typedef {import("./cards.js").Street} Street
 * @typedef {import("./state.js").AggressorState} AggressorState
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {{ cards: SevenEncodedCards, betFeatures: Float32Array }} EncodedState
 */

/**
 * @param {AggressorState} aggressors
 * @param {SeatIndex} seat
 */
export function isPreflopAggressor(aggressors, seat) {
  return aggressors.kind === "withPreflop" && aggressors.preflop === seat;
}

/**
 * @param {AggressorState} aggressors
 * @param {SeatIndex} seat
 */
export function isLastAggressor(aggressors, seat) {
  return aggressors.kind !== "none" && aggressors.last === seat;
}

const HIST_SLOTS = 16;
const HIST_FEAT_DIM = 7;
const HAND_BOARD_OFFSET = 7;
const STREET_OFFSET = 32;
const POSITION_OFFSET = 36;
const SCALAR_OFFSET = 42;
const SEAT_OFFSET = 54;
const LEGAL_ACTION_OFFSET = 78;
const HISTORY_OFFSET = 94;
const POSTFLOP_EXTRA_OFFSET = HISTORY_OFFSET + HIST_SLOTS * HIST_FEAT_DIM;
const POSTFLOP_EXTRA_DIM = 9;
const V6_EXTRA_OFFSET = POSTFLOP_EXTRA_OFFSET + POSTFLOP_EXTRA_DIM;
const V6_EXTRA_DIM = 5;
export const NLHE_FEATURE_DIM = V6_EXTRA_OFFSET + V6_EXTRA_DIM;

const STRAIGHT_WINDOWS = [
  0b11111 << 8,
  0b11111 << 7,
  0b11111 << 6,
  0b11111 << 5,
  0b11111 << 4,
  0b11111 << 3,
  0b11111 << 2,
  0b11111 << 1,
  0b11111,
  (1 << 12) | 0b1111,
];

const LOG_SCALE = 5.0;
const MADE_HAND_CAT_OFFSET = 7;

/**
 * @param {Int32Array} arr
 * @param {number} idx
 */
function intAt(arr, idx) {
  const value = arr[idx];
  if (value === undefined) {
    throw new RangeError(`Int32Array index ${idx} out of bounds`);
  }
  return value;
}

/**
 * @param {Float32Array} arr
 * @param {number} idx
 */
function floatAt(arr, idx) {
  const value = arr[idx];
  if (value === undefined) {
    throw new RangeError(`Float32Array index ${idx} out of bounds`);
  }
  return value;
}

/** @param {number} bbVal */
function logBb(bbVal) {
  if (!Number.isFinite(bbVal) || bbVal < 0) {
    throw new Error(`Expected non-negative finite bb amount, got ${bbVal}`);
  }
  return Math.log1p(bbVal) / LOG_SCALE;
}

/** @param {number} rankMask */
function hasFiveCardStraight(rankMask) {
  const wheelMask = (1 << 12) | 0b1111;
  if ((rankMask & wheelMask) === wheelMask) return true;
  for (let start = 0; start < 9; start += 1) {
    if (((rankMask >> start) & 0b11111) === 0b11111) return true;
  }
  return false;
}

/**
 * @param {readonly CardId[]} allCards
 * @param {number} s0
 * @param {number} s1
 */
function hasFlushDraw(allCards, s0, s1) {
  const suitCnt = new Int32Array(4);
  for (const card of allCards) {
    const su = card & 3;
    suitCnt[su] = intAt(suitCnt, su) + 1;
  }
  return intAt(suitCnt, s0) === 4 || intAt(suitCnt, s1) === 4;
}

/** @param {readonly CardId[]} allCards */
function normalizedStraightDrawOuts(allCards) {
  let presentMask = 0;
  for (const card of allCards) presentMask |= 1 << (card >> 2);
  let completing = 0;
  for (let cand = 0; cand < 13; cand += 1) {
    if (
      ((presentMask >> cand) & 1) === 0 &&
      hasFiveCardStraight(presentMask | (1 << cand))
    ) {
      completing += 1;
    }
  }
  return Math.min(completing, 4) / 4.0;
}

/** @param {readonly CardId[]} visBoard */
function computeBoardTexture(visBoard) {
  const rankCounts = new Int32Array(13);
  const suitCounts = new Int32Array(4);
  let maxBoardRank = 0;
  let maxRankMult = 0;
  let maxSuitMult = 0;
  for (const card of visBoard) {
    const r = card >> 2;
    const su = card & 3;
    maxBoardRank = Math.max(maxBoardRank, r);
    const rc = intAt(rankCounts, r) + 1;
    rankCounts[r] = rc;
    maxRankMult = Math.max(maxRankMult, rc);
    const sc = intAt(suitCounts, su) + 1;
    suitCounts[su] = sc;
    maxSuitMult = Math.max(maxSuitMult, sc);
  }
  return { maxBoardRank, maxRankMult, maxSuitMult };
}

/**
 * @param {Float32Array} out
 * @param {readonly [CardId, CardId]} hole
 */
function writeHoleFeatures(out, hole) {
  const r0 = hole[0] >> 2;
  const r1 = hole[1] >> 2;
  const hi = Math.max(r0, r1);
  const lo = Math.min(r0, r1);
  const gap = hi - lo;

  out[HAND_BOARD_OFFSET + 0] = hi / 12.0;
  out[HAND_BOARD_OFFSET + 1] = lo / 12.0;
  out[HAND_BOARD_OFFSET + 2] = Number(hi === lo);
  out[HAND_BOARD_OFFSET + 3] = Number((hole[0] & 3) === (hole[1] & 3));
  out[HAND_BOARD_OFFSET + 4] = gap / 12.0;
  out[HAND_BOARD_OFFSET + 5] = Number(gap === 1);
  out[HAND_BOARD_OFFSET + 6] = Number(hi >= 8 && lo >= 8);
  return { hi, lo };
}

/**
 * @param {Float32Array} out
 * @param {number} hi
 * @param {number} lo
 * @param {readonly CardId[]} visBoard
 */
function writeBoardTextureFeatures(out, hi, lo, visBoard) {
  const { maxBoardRank, maxRankMult, maxSuitMult } =
    computeBoardTexture(visBoard);
  const hasTopPair = hi === maxBoardRank || lo === maxBoardRank;
  const isOverpair = hi === lo && hi > maxBoardRank;
  out[HAND_BOARD_OFFSET + 18] = Number(hasTopPair || isOverpair);
  out[HAND_BOARD_OFFSET + 19] = Number(isOverpair);
  out[HAND_BOARD_OFFSET + 20] = Number(maxRankMult >= 2);
  out[HAND_BOARD_OFFSET + 21] = Number(maxRankMult >= 3);
  out[HAND_BOARD_OFFSET + 22] = Number(maxSuitMult >= 3);
  out[HAND_BOARD_OFFSET + 23] = Number(maxSuitMult === 2);
  out[HAND_BOARD_OFFSET + 24] = maxBoardRank / 12.0;
}

/** @param {number} bits */
function popcount13(bits) {
  let x = bits;
  let count = 0;
  while (x !== 0) {
    x &= x - 1;
    count += 1;
  }
  return count;
}

/** @param {number} rankMask */
function maxStraightWindowRanks(rankMask) {
  let best = 0;
  for (const w of STRAIGHT_WINDOWS) {
    best = Math.max(best, popcount13(rankMask & w));
  }
  return best;
}

/**
 * @param {readonly CardId[]} visBoard
 * @param {number} suit
 */
function highestUnseenCardOfSuit(visBoard, suit) {
  for (let r = 12; r >= 0; r -= 1) {
    const cid = (r << 2) | suit;
    if (!visBoard.includes(/** @type {CardId} */ (cid))) return cid;
  }
  throw new Error(`Board exhausted all 13 ranks of suit ${suit}`);
}

/**
 * @param {readonly [CardId, CardId]} hole
 * @param {readonly CardId[]} visBoard
 * @param {Int32Array} suitCounts
 * @param {number} maxSuitMult
 */
function computeFlushSuitBlocker(hole, visBoard, suitCounts, maxSuitMult) {
  if (maxSuitMult < 3) return 0.0;
  let flushSuit = 0;
  for (let su = 1; su < 4; su += 1) {
    if (intAt(suitCounts, su) > intAt(suitCounts, flushSuit)) flushSuit = su;
  }
  const nutCard = highestUnseenCardOfSuit(visBoard, flushSuit);
  if (hole[0] === nutCard || hole[1] === nutCard) return 1.0;
  if ((hole[0] & 3) === flushSuit || (hole[1] & 3) === flushSuit) return 0.5;
  return 0.0;
}

/**
 * @param {readonly [CardId, CardId]} hole
 * @param {readonly CardId[]} visBoard
 */
function hasNutFlushDraw(hole, visBoard) {
  const s0 = hole[0] & 3;
  const s1 = hole[1] & 3;
  const allSuitCounts = new Int32Array(4);
  allSuitCounts[s0] = intAt(allSuitCounts, s0) + 1;
  allSuitCounts[s1] = intAt(allSuitCounts, s1) + 1;
  for (const card of visBoard) {
    const su = card & 3;
    allSuitCounts[su] = intAt(allSuitCounts, su) + 1;
  }
  for (let su = 0; su < 4; su += 1) {
    if (intAt(allSuitCounts, su) === 4 && (s0 === su || s1 === su)) {
      const nutCard = highestUnseenCardOfSuit(visBoard, su);
      if (hole[0] === nutCard || hole[1] === nutCard) return 1.0;
    }
  }
  return 0.0;
}

/**
 * @param {Float32Array} out
 * @param {readonly [CardId, CardId]} hole
 * @param {readonly CardId[]} visBoard
 * @param {number} score
 */
function writePostflopExtraFeatures(out, hole, visBoard, score) {
  const suitCounts = new Int32Array(4);
  let boardRankMask = 0;
  let maxSuitMult = 0;
  for (const card of visBoard) {
    boardRankMask |= 1 << (card >> 2);
    const su = card & 3;
    const sc = intAt(suitCounts, su) + 1;
    suitCounts[su] = sc;
    maxSuitMult = Math.max(maxSuitMult, sc);
  }
  const maxWin = maxStraightWindowRanks(boardRankMask);

  out[POSTFLOP_EXTRA_OFFSET + 0] = computeHandStrengthPct(
    hole,
    visBoard,
    score,
  );
  out[POSTFLOP_EXTRA_OFFSET + 1] = ((score >> 16) & 0xf) / 12.0;
  out[POSTFLOP_EXTRA_OFFSET + 2] = ((score >> 12) & 0xf) / 12.0;
  out[POSTFLOP_EXTRA_OFFSET + 3] = Number(maxSuitMult >= 4);
  out[POSTFLOP_EXTRA_OFFSET + 4] = Number(maxWin >= 3);
  out[POSTFLOP_EXTRA_OFFSET + 5] = Number(maxWin >= 4);
  out[POSTFLOP_EXTRA_OFFSET + 6] = computeFlushSuitBlocker(
    hole,
    visBoard,
    suitCounts,
    maxSuitMult,
  );
  if (visBoard.length === 5) {
    out[POSTFLOP_EXTRA_OFFSET + 8] = Number(
      score === evaluateHand5to7(visBoard),
    );
  }
}

/**
 * @param {Float32Array} out
 * @param {readonly [CardId, CardId]} hole
 * @param {number} hi
 * @param {number} lo
 * @param {readonly CardId[]} visBoard
 * @param {Street} street
 */
function writePostflopFeatures(out, hole, hi, lo, visBoard, street) {
  const allCards = [hole[0], hole[1], ...visBoard];
  const score = evaluateHand5to7(allCards);
  const cat = score >> 20;
  if (cat < CAT_HIGH_CARD || cat > CAT_STRAIGHT_FLUSH) {
    throw new Error(`Invalid hand category from evaluator: ${cat}`);
  }
  out[HAND_BOARD_OFFSET + MADE_HAND_CAT_OFFSET + cat] = 1.0;

  if (street === 1 || street === 2) {
    out[HAND_BOARD_OFFSET + 16] = Number(
      hasFlushDraw(allCards, hole[0] & 3, hole[1] & 3),
    );
    out[HAND_BOARD_OFFSET + 17] = normalizedStraightDrawOuts(allCards);
    out[POSTFLOP_EXTRA_OFFSET + 7] = hasNutFlushDraw(hole, visBoard);
  }
  writeBoardTextureFeatures(out, hi, lo, visBoard);
  writePostflopExtraFeatures(out, hole, visBoard, score);
}

/**
 * @param {NLHEState} state
 * @param {SeatIndex} hero
 */
export function summarizeTableSeats(state, hero) {
  const n = state.numSeats;
  const heroOrd = (hero - state.button - 1 + n) % n;
  let maxOppStack = 0;
  let liveCount = 0;
  let canActCount = 0;
  let liveOpps = 0;
  let behindOpps = 0;

  for (const i of SEAT_INDICES) {
    const seat = state.seats[i];
    if (seat.kind === "folded") continue;
    liveCount += 1;
    if (seat.kind === "active") canActCount += 1;
    if (i === hero) continue;
    maxOppStack = Math.max(maxOppStack, seatStack(seat));
    liveOpps += 1;
    if ((i - state.button - 1 + n) % n < heroOrd) behindOpps += 1;
  }
  if (liveOpps === 0) {
    throw new Error("Active hand must have at least one live opponent");
  }
  return { maxOppStack, liveCount, canActCount, liveOpps, behindOpps };
}

/**
 * @param {Float32Array} out
 * @param {NLHEState} state
 * @param {SeatIndex} hero
 */
function writeScalarFeatures(out, state, hero) {
  const bb = state.bigBlind;
  const summary = summarizeTableSeats(state, hero);

  const potBb = state.pot / bb;
  const toCall = Math.max(0, state.currentBet - state.streetBets[hero]);
  const heroStackBb = seatStack(state.seats[hero]) / bb;
  const effStackBb = Math.min(heroStackBb, summary.maxOppStack / bb);
  const spr = effStackBb / Math.max(potBb, 1.0);

  out[SCALAR_OFFSET + 0] = logBb(potBb);
  out[SCALAR_OFFSET + 1] = logBb(toCall / bb);
  out[SCALAR_OFFSET + 2] = toCall / Math.max(state.pot + toCall, 1);
  out[SCALAR_OFFSET + 3] = logBb(heroStackBb);
  out[SCALAR_OFFSET + 4] = logBb(effStackBb);
  out[SCALAR_OFFSET + 5] = Math.log1p(spr) / 4.0;
  out[SCALAR_OFFSET + 6] =
    state.totalBets[hero] / Math.max(state.initialStacks[hero], 1);
  out[SCALAR_OFFSET + 7] = state.raisesThisStreet / 4.0;
  out[SCALAR_OFFSET + 8] = summary.liveCount / NUM_SEATS;
  out[SCALAR_OFFSET + 9] = summary.canActCount / NUM_SEATS;
  out[SCALAR_OFFSET + 10] = Number(toCall > 0);
  out[SCALAR_OFFSET + 11] = summary.behindOpps / summary.liveOpps;

  const { hu, sixMax } = lookupPreflopEquities(state.hole[hero]);
  const hs = floatAt(out, POSTFLOP_EXTRA_OFFSET + 0);
  out[V6_EXTRA_OFFSET + 0] = state.street > 0 ? hs ** summary.liveOpps : 0.0;
  out[V6_EXTRA_OFFSET + 1] = hu;
  out[V6_EXTRA_OFFSET + 2] = sixMax;
  out[V6_EXTRA_OFFSET + 3] = Number(isPreflopAggressor(state.aggressors, hero));
  out[V6_EXTRA_OFFSET + 4] = Number(isLastAggressor(state.aggressors, hero));
}

/**
 * @param {Float32Array} out
 * @param {NLHEState} state
 * @param {SeatIndex} hero
 */
function writeSeatFeatures(out, state, hero) {
  const bb = state.bigBlind;
  for (const k of SEAT_INDICES) {
    const s = seatAtOffset(hero + k);
    const seat = state.seats[s];
    const off = SEAT_OFFSET + k * 4;
    out[off + 0] = logBb(seatStack(seat) / bb);
    out[off + 1] = logBb(state.streetBets[s] / bb);
    out[off + 2] = Number(seat.kind !== "folded");
    out[off + 3] = Number(seat.kind === "allIn");
  }
}

/**
 * @param {Float32Array} out
 * @param {NLHEState} state
 * @param {SeatIndex} hero
 * @param {LegalAction[]} legalActions
 */
function writeActionAndHistoryFeatures(out, state, hero, legalActions) {
  const n = state.numSeats;
  const bb = state.bigBlind;
  for (const act of legalActions) {
    const off = LEGAL_ACTION_OFFSET + act.actionId * 2;
    out[off + 0] = 1.0;
    if (act.kind === "raise") out[off + 1] = logBb(act.raiseTo / bb);
  }

  const recent = state.history.slice(-HIST_SLOTS);
  for (const [idx, rec] of recent.entries()) {
    const off = HISTORY_OFFSET + idx * HIST_FEAT_DIM;
    out[off + 0] = ((rec.seat - hero + n) % n) / (n - 1);
    out[off + 1] = rec.street / 3.0;
    if (rec.action.kind === "call") {
      out[off + 2] = 1.0;
      out[off + 5] = logBb(rec.action.amountBb);
      out[off + 6] = Math.min(rec.action.potRatio, 3.0) / 3.0;
    } else if (rec.action.kind === "raise") {
      out[off + (rec.action.isAllIn ? 4 : 3)] = 1.0;
      out[off + 5] = logBb(rec.action.amountBb);
      out[off + 6] = Math.min(rec.action.potRatio, 3.0) / 3.0;
    }
  }
}

/**
 * @param {NLHEState} state
 * @param {LegalAction[]} legalActions
 * @returns {EncodedState}
 */
export function encodeState(state, legalActions) {
  if (state.phase.kind !== "active") {
    throw new Error("Cannot encode terminal hand state");
  }
  const hero = state.phase.actingSeat;
  const heroHole = state.hole[hero];

  const out = new Float32Array(NLHE_FEATURE_DIM);
  const cards = canonicalizeCards(heroHole, state.board, state.street);

  const { hi, lo } = writeHoleFeatures(out, heroHole);
  const visCount = VISIBLE_BOARD_CARDS[state.street];
  if (visCount === 0) {
    const cat = hi === lo ? CAT_ONE_PAIR : CAT_HIGH_CARD;
    out[HAND_BOARD_OFFSET + MADE_HAND_CAT_OFFSET + cat] = 1.0;
  } else {
    writePostflopFeatures(
      out,
      heroHole,
      hi,
      lo,
      state.board.slice(0, visCount),
      state.street,
    );
  }

  out[STREET_OFFSET + state.street] = 1.0;
  out[
    POSITION_OFFSET + ((hero - state.button + state.numSeats) % state.numSeats)
  ] = 1.0;
  writeScalarFeatures(out, state, hero);
  writeSeatFeatures(out, state, hero);
  writeActionAndHistoryFeatures(out, state, hero, legalActions);
  return { cards, betFeatures: out.subarray(HAND_BOARD_OFFSET) };
}
