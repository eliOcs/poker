import { ALL_CARD_IDS, evaluateHand5to7 } from "./cards.js";
import { lookupPreflopEquities } from "./preflop-equity.js";
import { flushDrawSuit, straightDrawHits } from "./river-range-features.js";
import {
  createSeatRanges,
  estimateDistilledEntryRanges,
} from "./river-range-net.js";
import { VISIBLE_BOARD_CARDS, seatAtOffset } from "./state.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-range-net.js").ComboCount} ComboCount
 * @typedef {import("./river-range-net.js").ComboPairs} ComboPairs
 * @typedef {import("./river-range-net.js").StreetEntryCombos} StreetEntryCombos
 * @typedef {import("./state.js").ActionRecord} ActionRecord
 * @typedef {import("./state.js").FiveCardBoard} FiveCardBoard
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {{ callCutScale: number, drawBoost: number, bluffWeight: number }} PostflopStreetParams
 * @typedef {object} BoardCombos
 * @property {1081} count
 * @property {CardId[]} c0
 * @property {CardId[]} c1
 * @property {Int32Array} score
 * @property {Int32Array} groupStarts
 * @property {Int32Array} groupEnds
 * @property {number} numGroups
 * @typedef {BoardCombos & { heroIdx: number }} RiverCombos
 */

export const NUM_CARDS = 52;
export const RIVER_COMBOS = 1081;
export const TURN_COMBOS = 1128;

/** @type {Record<SeatIndex, number>} */
const OPEN_RAISE_THRESHOLDS = {
  0: 0.34,
  1: 0.36,
  2: 0.36,
  3: 0.56,
  4: 0.5,
  5: 0.44,
};

/** @type {Record<1 | 2, PostflopStreetParams>} */
const POSTFLOP_STREET_PARAMS = {
  1: { callCutScale: 0.85, drawBoost: 0.24, bluffWeight: 0.55 },
  2: { callCutScale: 1.0, drawBoost: 0.14, bluffWeight: 0.42 },
};

const PREFLOP_SCORE = buildPreflopScoreTable();

/**
 * @param {Float32Array} arr
 * @param {number} idx
 */
function f32At(arr, idx) {
  const val = arr[idx];
  if (val === undefined) {
    throw new RangeError(`Float32Array index ${idx} out of bounds`);
  }
  return val;
}

/**
 * @param {Int32Array} arr
 * @param {number} idx
 */
function i32At(arr, idx) {
  const val = arr[idx];
  if (val === undefined) {
    throw new RangeError(`Int32Array index ${idx} out of bounds`);
  }
  return val;
}

/**
 * @param {readonly CardId[]} arr
 * @param {number} idx
 * @returns {CardId}
 */
function cardAt(arr, idx) {
  const val = arr[idx];
  if (val === undefined) {
    throw new RangeError(`CardId array index ${idx} out of bounds`);
  }
  return val;
}

/** @returns {Float32Array} */
function buildPreflopScoreTable() {
  const table = new Float32Array(NUM_CARDS * NUM_CARDS);
  for (let a = 0; a < ALL_CARD_IDS.length; a += 1) {
    const ca = cardAt(ALL_CARD_IDS, a);
    for (let b = a + 1; b < ALL_CARD_IDS.length; b += 1) {
      const cb = cardAt(ALL_CARD_IDS, b);
      const { hu, sixMax } = lookupPreflopEquities([ca, cb]);
      const blended =
        0.65 * ((hu - 0.32) / 0.54) + 0.35 * ((sixMax - 0.085) / 0.41);
      const clamped = Math.max(0, Math.min(1, blended));
      table[ca * NUM_CARDS + cb] = clamped;
      table[cb * NUM_CARDS + ca] = clamped;
    }
  }
  return table;
}

/** @param {number} x */
function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

/**
 * @param {Int32Array} score
 */
function buildScoreGroups(score) {
  /** @type {number[]} */
  const starts = [];
  /** @type {number[]} */
  const ends = [];
  let g = 0;
  while (g < RIVER_COMBOS) {
    const target = i32At(score, g);
    let end = g + 1;
    while (end < RIVER_COMBOS && i32At(score, end) === target) end += 1;
    starts.push(g);
    ends.push(end);
    g = end;
  }
  return {
    groupStarts: new Int32Array(starts),
    groupEnds: new Int32Array(ends),
    numGroups: starts.length,
  };
}

/**
 * @param {FiveCardBoard} board
 */
function enumerateUnsortedCombos(board) {
  const dead = new Set(board);
  /** @type {CardId[]} */
  const rawC0 = [];
  /** @type {CardId[]} */
  const rawC1 = [];
  const rawScore = new Int32Array(RIVER_COMBOS);
  const order = new Int32Array(RIVER_COMBOS);
  /** @type {CardId[]} */
  const seven = [
    board[0],
    board[0],
    board[0],
    board[1],
    board[2],
    board[3],
    board[4],
  ];

  let idx = 0;
  for (let a = 0; a < ALL_CARD_IDS.length; a += 1) {
    const ca = cardAt(ALL_CARD_IDS, a);
    if (dead.has(ca)) continue;
    seven[0] = ca;
    for (let b = a + 1; b < ALL_CARD_IDS.length; b += 1) {
      const cb = cardAt(ALL_CARD_IDS, b);
      if (dead.has(cb)) continue;
      seven[1] = cb;
      rawC0.push(ca);
      rawC1.push(cb);
      rawScore[idx] = evaluateHand5to7(seven);
      order[idx] = idx;
      idx += 1;
    }
  }
  if (idx !== RIVER_COMBOS) {
    throw new Error(`Expected ${RIVER_COMBOS} river combos, built ${idx}`);
  }
  return { rawC0, rawC1, rawScore, order };
}

/** @param {FiveCardBoard} board @returns {BoardCombos} */
export function buildBoardCombos(board) {
  const { rawC0, rawC1, rawScore, order } = enumerateUnsortedCombos(board);
  order.sort((i, j) => i32At(rawScore, i) - i32At(rawScore, j));
  /** @type {CardId[]} */
  const c0 = [];
  /** @type {CardId[]} */
  const c1 = [];
  const score = new Int32Array(RIVER_COMBOS);
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const src = i32At(order, i);
    c0.push(cardAt(rawC0, src));
    c1.push(cardAt(rawC1, src));
    score[i] = i32At(rawScore, src);
  }
  return { count: RIVER_COMBOS, c0, c1, score, ...buildScoreGroups(score) };
}

/**
 * @param {FiveCardBoard} board
 * @param {readonly [CardId, CardId]} heroHole
 * @returns {RiverCombos}
 */
export function buildRiverCombos(board, heroHole) {
  const bc = buildBoardCombos(board);
  const [hLo, hHi] =
    heroHole[0] < heroHole[1] ? heroHole : [heroHole[1], heroHole[0]];
  const heroIdx = bc.c0.findIndex((c, i) => c === hLo && bc.c1[i] === hHi);
  if (heroIdx < 0) throw new Error("Hero hole cards collide with river board");
  return { ...bc, heroIdx };
}

/**
 * @param {number} rankMask
 * @param {number} score
 */
function straightDrawStrength(rankMask, score) {
  const hits = straightDrawHits(rankMask, score);
  if (hits >= 2) return 0.85;
  return hits === 1 ? 0.45 : 0;
}

/**
 * @param {Int32Array} boardSuitCnt
 * @param {CardId} a
 * @param {CardId} b
 */
function flushDrawIndicator(boardSuitCnt, a, b) {
  return flushDrawSuit(boardSuitCnt, a, b) === undefined ? 0 : 1;
}

/**
 * @param {Int32Array} scores
 * @param {Int32Array} order
 */
function scoresToPercentiles(scores, order) {
  const n = scores.length;
  order.sort((i, j) => i32At(scores, i) - i32At(scores, j));
  const pct = new Float32Array(n);
  let i = 0;
  while (i < n) {
    const s = i32At(scores, i32At(order, i));
    let j = i + 1;
    while (j < n && i32At(scores, i32At(order, j)) === s) j += 1;
    const mid = (i + j - 1) / (2 * (n - 1));
    for (let k = i; k < j; k += 1) pct[i32At(order, k)] = mid;
    i = j;
  }
  return pct;
}

/**
 * @param {ComboPairs} combos
 * @param {FiveCardBoard} board
 * @param {3 | 4} boardLen
 */
function computeStreetStrengthAndDraws(combos, board, boardLen) {
  const scores = new Int32Array(combos.count);
  const order = new Int32Array(combos.count);
  const draws = new Float32Array(combos.count);
  const boardSuitCnt = new Int32Array(4);
  let boardRankMask = 0;
  /** @type {CardId[]} */
  const cards = [board[0], board[0], board[0], board[1], board[2]];
  if (boardLen === 4) cards.push(board[3]);

  for (let i = 0; i < boardLen; i += 1) {
    const card = cardAt(board, i);
    boardSuitCnt[card & 3] = i32At(boardSuitCnt, card & 3) + 1;
    boardRankMask |= 1 << (card >> 2);
  }

  for (let i = 0; i < combos.count; i += 1) {
    const a = cardAt(combos.c0, i);
    const b = cardAt(combos.c1, i);
    cards[0] = a;
    cards[1] = b;
    const sc = evaluateHand5to7(cards);
    scores[i] = sc;
    order[i] = i;
    const fd = flushDrawIndicator(boardSuitCnt, a, b);
    const rMask = boardRankMask | (1 << (a >> 2)) | (1 << (b >> 2));
    const sd = straightDrawStrength(rMask, sc);
    draws[i] = Math.min(1, fd + sd * 0.7);
  }

  return { pct: scoresToPercentiles(scores, order), draws };
}

/**
 * @param {Float32Array} range
 * @param {ComboPairs} combos
 * @param {number} pfRaises
 * @param {SeatIndex} relPos
 */
function applyPreflopRaiseUpdate(range, combos, pfRaises, relPos) {
  if (pfRaises === 0) {
    const thresh = OPEN_RAISE_THRESHOLDS[relPos];
    for (let i = 0; i < range.length; i += 1) {
      const s = f32At(
        PREFLOP_SCORE,
        cardAt(combos.c0, i) * NUM_CARDS + cardAt(combos.c1, i),
      );
      range[i] = f32At(range, i) * (0.06 + 0.94 * sigmoid((s - thresh) * 9.0));
    }
    return;
  }
  if (pfRaises === 1) {
    for (let i = 0; i < range.length; i += 1) {
      const a = cardAt(combos.c0, i);
      const b = cardAt(combos.c1, i);
      const s = f32At(PREFLOP_SCORE, a * NUM_CARDS + b);
      const suited = (a & 3) === (b & 3) ? 0.08 : 0;
      const val = sigmoid((s - 0.64) * 10.0);
      const bluff = 0.25 * Math.exp(-Math.pow((s + suited - 0.48) / 0.14, 2));
      range[i] = f32At(range, i) * (0.05 + 0.95 * Math.min(1, val + bluff));
    }
    return;
  }
  for (let i = 0; i < range.length; i += 1) {
    const s = f32At(
      PREFLOP_SCORE,
      cardAt(combos.c0, i) * NUM_CARDS + cardAt(combos.c1, i),
    );
    range[i] = f32At(range, i) * (0.04 + 0.96 * sigmoid((s - 0.74) * 11.0));
  }
}

/**
 * @param {number} pfRaises
 * @param {boolean} isBb
 */
function preflopCallParams(pfRaises, isBb) {
  if (pfRaises === 1) {
    return {
      lowThresh: isBb ? 0.22 : 0.44,
      slope: 8.0,
      capAt: 0.8,
      capWeight: 0.55,
      minW: 0.06,
    };
  }
  return {
    lowThresh: pfRaises === 2 ? 0.54 : 0.66,
    slope: 9.0,
    capAt: 0.88,
    capWeight: 0.45,
    minW: 0.05,
  };
}

/**
 * @param {Float32Array} range
 * @param {ComboPairs} combos
 * @param {number} pfRaises
 * @param {boolean} isBb
 */
function applyPreflopCallUpdate(range, combos, pfRaises, isBb) {
  if (pfRaises === 0) {
    for (let i = 0; i < range.length; i += 1) {
      const s = f32At(
        PREFLOP_SCORE,
        cardAt(combos.c0, i) * NUM_CARDS + cardAt(combos.c1, i),
      );
      const cap = 1 - 0.65 * sigmoid((s - 0.78) * 10.0);
      const floor = isBb ? 1.0 : 0.15 + 0.85 * sigmoid((s - 0.28) * 7.0);
      range[i] = f32At(range, i) * Math.max(0.08, cap * floor);
    }
    return;
  }
  const { lowThresh, slope, capAt, capWeight, minW } = preflopCallParams(
    pfRaises,
    isBb,
  );
  for (let i = 0; i < range.length; i += 1) {
    const s = f32At(
      PREFLOP_SCORE,
      cardAt(combos.c0, i) * NUM_CARDS + cardAt(combos.c1, i),
    );
    const cont = sigmoid((s - lowThresh) * slope);
    const cap = 1 - capWeight * sigmoid((s - capAt) * 11.0);
    range[i] = f32At(range, i) * (minW + (1 - minW) * cont * cap);
  }
}

/**
 * @param {Float32Array} range
 * @param {Float32Array} pct
 */
function applyPostflopCheckUpdate(range, pct) {
  for (let i = 0; i < range.length; i += 1) {
    const trapDown = 1 - 0.247 * sigmoid((f32At(pct, i) - 0.88) * 10.0);
    range[i] = f32At(range, i) * trapDown;
  }
}

/**
 * @param {Float32Array} range
 * @param {Float32Array} pct
 * @param {Float32Array} draws
 * @param {PostflopStreetParams} params
 * @param {number} potRatio
 */
function applyPostflopCallUpdate(range, pct, draws, params, potRatio) {
  const pr = Math.min(2.5, Math.max(0.1, potRatio));
  const mdf = 1 / (1 + pr);
  const cut = Math.max(0.12, Math.min(0.82, (1 - mdf) * params.callCutScale));
  for (let i = 0; i < range.length; i += 1) {
    const p = f32At(pct, i);
    const eq = Math.min(1, p + params.drawBoost * f32At(draws, i));
    const cont = sigmoid((eq - cut) * 4.5);
    const cap = 1 - 0.182 * sigmoid((p - 0.94) * 14.0);
    range[i] = f32At(range, i) * (0.14 + 0.86 * cont * cap);
  }
}

/**
 * @param {Float32Array} range
 * @param {Float32Array} pct
 * @param {Float32Array} draws
 * @param {PostflopStreetParams} params
 * @param {number} potRatio
 * @param {number} streetRaises
 */
function applyPostflopRaiseUpdate(
  range,
  pct,
  draws,
  params,
  potRatio,
  streetRaises,
) {
  const pr = Math.min(2.5, Math.max(0.15, potRatio));
  const valCut =
    streetRaises === 0
      ? Math.min(0.82, 0.56 + 0.18 * Math.min(pr, 1.5))
      : Math.min(0.88, 0.72 + 0.1 * Math.min(pr, 1.5));
  for (let i = 0; i < range.length; i += 1) {
    const val = sigmoid((f32At(pct, i) - valCut) * 5.5);
    const semiBluff = params.bluffWeight * f32At(draws, i);
    const w = Math.min(1, Math.max(val, semiBluff));
    range[i] = f32At(range, i) * (0.22 + 0.78 * w);
  }
}

/**
 * @param {ActionRecord} rec
 */
function requireLiveAction(rec) {
  if (rec.action.kind === "fold") {
    throw new Error(
      `Live river seat ${rec.seat} has a recorded fold on street ${rec.street}`,
    );
  }
  return rec.action;
}

/**
 * @param {Float32Array} range
 * @param {ActionRecord} rec
 * @param {Float32Array} pct
 * @param {Float32Array} draws
 * @param {PostflopStreetParams} params
 * @param {number} streetRaises
 */
function applyPostflopAction(range, rec, pct, draws, params, streetRaises) {
  const action = requireLiveAction(rec);
  if (action.kind === "raise") {
    applyPostflopRaiseUpdate(
      range,
      pct,
      draws,
      params,
      action.potRatio,
      streetRaises,
    );
    return;
  }
  if (action.amountBb === 0) applyPostflopCheckUpdate(range, pct);
  else applyPostflopCallUpdate(range, pct, draws, params, action.potRatio);
}

/** @param {Float32Array} range */
function normalizeRangeInPlace(range) {
  let sum = 0;
  for (let i = 0; i < range.length; i += 1) sum += f32At(range, i);
  if (sum <= 0) throw new Error("River range weights collapsed to zero");
  const inv = 1 / sum;
  for (let i = 0; i < range.length; i += 1) range[i] = f32At(range, i) * inv;
}

/**
 * @param {NLHEState} state
 * @param {ComboPairs} combos
 * @param {Map<SeatIndex, Float32Array>} rangeBySeat
 */
function replayPreflopRanges(state, combos, rangeBySeat) {
  const bbSeat = seatAtOffset(state.sbSeat + 1);
  let pfRaises = 0;
  for (const rec of state.history) {
    if (rec.street !== 0) break;
    const range = rangeBySeat.get(rec.seat);
    if (range) {
      const action = requireLiveAction(rec);
      const relPos = seatAtOffset(rec.seat - state.button);
      if (action.kind === "raise") {
        applyPreflopRaiseUpdate(range, combos, pfRaises, relPos);
      } else {
        applyPreflopCallUpdate(range, combos, pfRaises, rec.seat === bbSeat);
      }
    }
    if (rec.action.kind === "raise") pfRaises += 1;
  }
}

/**
 * @param {NLHEState} state
 * @param {ComboPairs} combos
 * @param {Map<SeatIndex, Float32Array>} rangeBySeat
 * @param {1 | 2} street
 */
function replayPostflopStreet(state, combos, rangeBySeat, street) {
  const streetRecs = state.history.filter((h) => h.street === street);
  if (streetRecs.length === 0) {
    throw new Error(
      `Expected recorded actions on street ${street} before active river`,
    );
  }
  const params = POSTFLOP_STREET_PARAMS[street];
  const { pct, draws } = computeStreetStrengthAndDraws(
    combos,
    state.board,
    VISIBLE_BOARD_CARDS[street],
  );
  let streetRaises = 0;
  for (const rec of streetRecs) {
    const range = rangeBySeat.get(rec.seat);
    if (range) {
      applyPostflopAction(range, rec, pct, draws, params, streetRaises);
    }
    if (rec.action.kind === "raise") streetRaises += 1;
  }
}

const DISTILLED_RANGE_WEIGHT = 0.65;
const HEURISTIC_RANGE_WEIGHT = 1 - DISTILLED_RANGE_WEIGHT;

/**
 * @param {Float32Array} target
 * @param {Float32Array} distilled
 */
function blendRangeInPlace(target, distilled) {
  for (let i = 0; i < target.length; i += 1) {
    target[i] =
      Math.pow(f32At(distilled, i), DISTILLED_RANGE_WEIGHT) *
      Math.pow(f32At(target, i), HEURISTIC_RANGE_WEIGHT);
  }
}

/** @param {NLHEState} state @param {StreetEntryCombos} entry @param {readonly [SeatIndex, SeatIndex] | readonly [SeatIndex, SeatIndex, SeatIndex]} seats @returns {[Float32Array, Float32Array] | [Float32Array, Float32Array, Float32Array]} */
function estimateEntryRanges(state, entry, seats) {
  const { combos } = entry;
  const { ranges, rangeBySeat } = createSeatRanges(seats, combos.count);

  replayPreflopRanges(state, combos, rangeBySeat);
  replayPostflopStreet(state, combos, rangeBySeat, 1);
  if (entry.street === 3) {
    replayPostflopStreet(state, combos, rangeBySeat, 2);
  }
  for (const range of ranges) normalizeRangeInPlace(range);

  const distilled = estimateDistilledEntryRanges(state, entry, seats);
  if (ranges.length !== distilled.length) {
    throw new Error("Distilled range count does not match seat count");
  }
  blendRangeInPlace(ranges[0], distilled[0]);
  blendRangeInPlace(ranges[1], distilled[1]);
  if (ranges.length === 3 && distilled.length === 3) {
    blendRangeInPlace(ranges[2], distilled[2]);
  }
  for (const range of ranges) normalizeRangeInPlace(range);
  return ranges;
}

/** @param {NLHEState} state @param {RiverCombos} combos @param {readonly [SeatIndex, SeatIndex] | readonly [SeatIndex, SeatIndex, SeatIndex]} seats */
export function estimateRiverEntryRanges(state, combos, seats) {
  return estimateEntryRanges(state, { street: 3, combos }, seats);
}

/** @param {NLHEState} state @param {{ count: 1128, c0: readonly CardId[], c1: readonly CardId[] }} combos @param {readonly [SeatIndex, SeatIndex]} seats @returns {[Float32Array, Float32Array]} */
export function estimateTurnEntryRanges(state, combos, seats) {
  const ranges = estimateEntryRanges(state, { street: 2, combos }, seats);
  if (ranges.length !== 2) throw new Error("Expected 2 turn entry ranges");
  return ranges;
}
