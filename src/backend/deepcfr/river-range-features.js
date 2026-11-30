import { ALL_CARD_IDS, evaluateHand5to7 } from "./cards.js";
import {
  isLastAggressor,
  isPreflopAggressor,
  summarizeTableSeats,
} from "./features.js";
import { lookupPreflopEquities } from "./preflop-equity.js";
import { seatAtOffset, seatStack } from "./state.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./state.js").FiveCardBoard} FiveCardBoard
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {0 | 1 | 2} PreRiverStreet
 * @typedef {[CardId, CardId, CardId] | [CardId, CardId, CardId, CardId]} FlopOrTurnBoard
 * @typedef {Omit<NLHEState, "street"> & { street: PreRiverStreet }} PreRiverState
 * @typedef {object} BoardSummary
 * @property {Int32Array} bSuits
 * @property {Int32Array} bRanks
 * @property {number} bRmask
 * @property {number} bMaxR
 * @property {number} maxRc
 * @property {number} maxSc
 * @property {number} domSuit
 * @property {number} domSuitCnt
 */

export const RANGE_NUM_CARDS = 52;
export const RANGE_RIVER_COMBOS = 1081;
export const RANGE_CTX_DIM = 33;
export const RANGE_COMBO_DIM = 16;
export const RANGE_PREFLOP_CLASSES = 169;
export const RANGE_PREFLOP_FEAT_DIM = 7;

const HS_CARD_PREF = new Int32Array(RANGE_NUM_CARDS);
const HS_GROUP_CARD = new Int32Array(RANGE_NUM_CARDS);

/** @param {Float32Array} arr @param {number} idx */
function f32(arr, idx) {
  const v = arr[idx];
  if (v === undefined) throw new RangeError(`Float32Array index ${idx}`);
  return v;
}

/** @param {Int32Array} arr @param {number} idx */
function i32(arr, idx) {
  const v = arr[idx];
  if (v === undefined) throw new RangeError(`Int32Array index ${idx}`);
  return v;
}

/** @param {Uint8Array} arr @param {number} idx */
function u8(arr, idx) {
  const v = arr[idx];
  if (v === undefined) throw new RangeError(`Uint8Array index ${idx}`);
  return v;
}

/** @param {readonly CardId[]} arr @param {number} idx @returns {CardId} */
function cardAt(arr, idx) {
  const v = arr[idx];
  if (v === undefined) throw new RangeError(`CardId index ${idx}`);
  return v;
}

/** @param {number} bits */
function popcount5(bits) {
  return (
    (bits & 1) +
    ((bits >> 1) & 1) +
    ((bits >> 2) & 1) +
    ((bits >> 3) & 1) +
    ((bits >> 4) & 1)
  );
}

/** @returns {{ pfFeats: Float32Array, pfClass: Uint8Array }} */
function buildPreflopTables() {
  const pfFeats = new Float32Array(
    RANGE_NUM_CARDS * RANGE_NUM_CARDS * RANGE_PREFLOP_FEAT_DIM,
  );
  const pfClass = new Uint8Array(RANGE_NUM_CARDS * RANGE_NUM_CARDS);
  for (let i = 0; i < ALL_CARD_IDS.length; i += 1) {
    const a = cardAt(ALL_CARD_IDS, i);
    for (let j = i + 1; j < ALL_CARD_IDS.length; j += 1) {
      const b = cardAt(ALL_CARD_IDS, j);
      const r0 = a >> 2;
      const r1 = b >> 2;
      const hi = r0 >= r1 ? r0 : r1;
      const lo = r0 >= r1 ? r1 : r0;
      const suited = (a & 3) === (b & 3);
      const cls = suited ? hi * 13 + lo : lo * 13 + hi;
      pfClass[a * RANGE_NUM_CARDS + b] = cls;
      pfClass[b * RANGE_NUM_CARDS + a] = cls;
      const { hu, sixMax } = lookupPreflopEquities([a, b]);
      for (const pairIdx of [
        a * RANGE_NUM_CARDS + b,
        b * RANGE_NUM_CARDS + a,
      ]) {
        const base = pairIdx * RANGE_PREFLOP_FEAT_DIM;
        pfFeats[base + 0] = hi / 12;
        pfFeats[base + 1] = lo / 12;
        pfFeats[base + 2] = hi === lo ? 1 : 0;
        pfFeats[base + 3] = suited ? 1 : 0;
        pfFeats[base + 4] = (hi - lo) / 12;
        pfFeats[base + 5] = hu;
        pfFeats[base + 6] = sixMax;
      }
    }
  }
  return { pfFeats, pfClass };
}

export const { pfFeats: PF_FEATS, pfClass: PF_CLASS } = buildPreflopTables();

/**
 * @param {Int32Array} counts
 * @param {Int32Array} order
 * @param {Uint8Array} p0
 * @param {Uint8Array} p1
 * @param {number} start
 * @param {number} end
 */
function addCardCounts(counts, order, p0, p1, start, end) {
  for (let t = start; t < end; t += 1) {
    const pi = i32(order, t);
    const a = u8(p0, pi);
    const b = u8(p1, pi);
    counts[a] = i32(counts, a) + 1;
    counts[b] = i32(counts, b) + 1;
  }
}

/**
 * @param {FiveCardBoard} board
 * @param {1 | 2} street
 * @returns {FlopOrTurnBoard}
 */
export function flopOrTurnBoard(board, street) {
  return street === 1
    ? [board[0], board[1], board[2]]
    : [board[0], board[1], board[2], board[3]];
}

/**
 * @param {FlopOrTurnBoard} visBoard
 */
function evaluateUnseenPairs(visBoard) {
  const dead = new Set(visBoard);
  /** @type {CardId[]} */
  const rem = [];
  for (const c of ALL_CARD_IDS) {
    if (!dead.has(c)) rem.push(c);
  }
  const m = (rem.length * (rem.length - 1)) / 2;
  const p0 = new Uint8Array(m);
  const p1 = new Uint8Array(m);
  const scores = new Int32Array(m);
  const order = new Int32Array(m);
  /** @type {CardId[]} */
  const cards = [cardAt(rem, 0), cardAt(rem, 1), ...visBoard];

  let k = 0;
  for (let i = 0; i < rem.length; i += 1) {
    const a = cardAt(rem, i);
    cards[0] = a;
    for (let j = i + 1; j < rem.length; j += 1) {
      const b = cardAt(rem, j);
      cards[1] = b;
      p0[k] = a;
      p1[k] = b;
      scores[k] = evaluateHand5to7(cards);
      order[k] = k;
      k += 1;
    }
  }
  order.sort((x, y) => i32(scores, x) - i32(scores, y));
  const denom = ((rem.length - 2) * (rem.length - 3)) / 2;
  return { m, p0, p1, scores, order, denom };
}

/**
 * @param {FlopOrTurnBoard} visBoard
 * @returns {Float32Array}
 */
export function buildStreetHandStrengthMap(visBoard) {
  const { m, p0, p1, scores, order, denom } = evaluateUnseenPairs(visBoard);
  const hsMap = new Float32Array(RANGE_NUM_CARDS * RANGE_NUM_CARDS);
  HS_CARD_PREF.fill(0);
  let pref = 0;
  let idx = 0;
  while (idx < m) {
    const sc = i32(scores, i32(order, idx));
    let end = idx + 1;
    while (end < m && i32(scores, i32(order, end)) === sc) end += 1;
    const gSize = end - idx;
    HS_GROUP_CARD.fill(0);
    addCardCounts(HS_GROUP_CARD, order, p0, p1, idx, end);
    for (let t = idx; t < end; t += 1) {
      const pi = i32(order, t);
      const a = u8(p0, pi);
      const b = u8(p1, pi);
      const wins = pref - i32(HS_CARD_PREF, a) - i32(HS_CARD_PREF, b);
      const ties =
        gSize - 1 - (i32(HS_GROUP_CARD, a) - 1) - (i32(HS_GROUP_CARD, b) - 1);
      const val = (wins + 0.5 * ties) / denom;
      hsMap[a * RANGE_NUM_CARDS + b] = val;
      hsMap[b * RANGE_NUM_CARDS + a] = val;
    }
    addCardCounts(HS_CARD_PREF, order, p0, p1, idx, end);
    pref += gSize;
    idx = end;
  }
  return hsMap;
}

/**
 * @param {FlopOrTurnBoard} visBoard
 * @returns {BoardSummary}
 */
export function summarizeBoard(visBoard) {
  const bSuits = new Int32Array(4);
  const bRanks = new Int32Array(13);
  let bRmask = 0;
  let bMaxR = 0;
  let maxRc = 0;
  let maxSc = 0;
  for (const c of visBoard) {
    const r = c >> 2;
    const su = c & 3;
    const rc = i32(bRanks, r) + 1;
    const sc = i32(bSuits, su) + 1;
    bRanks[r] = rc;
    bSuits[su] = sc;
    if (rc > maxRc) maxRc = rc;
    if (sc > maxSc) maxSc = sc;
    bRmask |= 1 << r;
    if (r > bMaxR) bMaxR = r;
  }
  let domSuit = 0;
  for (let su = 1; su < 4; su += 1) {
    if (i32(bSuits, su) > i32(bSuits, domSuit)) domSuit = su;
  }
  return {
    bSuits,
    bRanks,
    bRmask,
    bMaxR,
    maxRc,
    maxSc,
    domSuit,
    domSuitCnt: i32(bSuits, domSuit),
  };
}

/**
 * @param {CardId} card
 * @returns {0 | 1 | 2 | 3}
 */
function suitOf(card) {
  return /** @type {0 | 1 | 2 | 3} */ (card & 3);
}

/**
 * @param {Int32Array} bSuits
 * @param {CardId} a
 * @param {CardId} b
 * @returns {0 | 1 | 2 | 3 | undefined}
 */
export function flushDrawSuit(bSuits, a, b) {
  const s0 = suitOf(a);
  const s1 = suitOf(b);
  const cA = i32(bSuits, s0) + 1 + (s0 === s1 ? 1 : 0);
  const cB = s0 === s1 ? cA : i32(bSuits, s1) + 1;
  if (cA === 4) return s0;
  if (cB === 4) return s1;
  return undefined;
}

/**
 * @param {Int32Array} bSuits
 * @param {CardId} a
 * @param {CardId} b
 */
function flushDrawFeature(bSuits, a, b) {
  const fdSuit = flushDrawSuit(bSuits, a, b);
  if (fdSuit === undefined) return 0;
  const isNut =
    ((a & 3) === fdSuit && a >> 2 >= 11) ||
    ((b & 3) === fdSuit && b >> 2 >= 11);
  return isNut ? 1.5 : 1;
}

/**
 * @param {number} rankMask
 * @param {number} score
 */
export function straightDrawHits(rankMask, score) {
  if (score >> 20 >= 4) return 0;
  let hits = 0;
  for (let start = 0; start < 9; start += 1) {
    if (popcount5((rankMask >> start) & 0b11111) === 4) hits += 1;
  }
  if (popcount5((rankMask & 0b1111) | ((rankMask >> 8) & 0b10000)) === 4) {
    hits += 1;
  }
  return hits;
}

/**
 * @param {number} bRmask
 * @param {number} r0
 * @param {number} r1
 * @param {number} handScore
 */
function straightDrawFeature(bRmask, r0, r1, handScore) {
  const hits = straightDrawHits(bRmask | (1 << r0) | (1 << r1), handScore);
  if (hits >= 2) return 1;
  return hits === 1 ? 0.5 : 0;
}

/**
 * @param {number} r0
 * @param {number} r1
 * @param {number} bMaxR
 */
function topOrOverpairScore(r0, r1, bMaxR) {
  let score = 0;
  if (r0 === r1 && r0 > bMaxR) score += 1;
  if (r0 === bMaxR || r1 === bMaxR) score += 0.6;
  return score;
}

/**
 * @param {Float32Array} out
 * @param {CardId} a
 * @param {CardId} b
 * @param {number} handScore
 * @param {Float32Array} hsMap
 * @param {BoardSummary} bs
 */
export function fillPostflopComboFeatures(out, a, b, handScore, hsMap, bs) {
  const pfOff = (a * RANGE_NUM_CARDS + b) * RANGE_PREFLOP_FEAT_DIM;
  for (let c = 0; c < RANGE_PREFLOP_FEAT_DIM; c += 1) {
    out[c] = f32(PF_FEATS, pfOff + c);
  }
  const cat = handScore >> 20;
  const r0 = a >> 2;
  const s0 = a & 3;
  const r1 = b >> 2;
  const s1 = b & 3;

  out[7] = f32(hsMap, a * RANGE_NUM_CARDS + b);
  out[8] = Math.min(cat, 8) / 8;
  out[9] = ((handScore >> 16) & 0xf) / 12;
  out[10] = topOrOverpairScore(r0, r1, bs.bMaxR);
  out[11] = (Number(r0 > bs.bMaxR) + Number(r1 > bs.bMaxR)) / 2;
  out[12] = flushDrawFeature(bs.bSuits, a, b);
  out[13] = straightDrawFeature(bs.bRmask, r0, r1, handScore);
  out[14] = Number(
    bs.domSuitCnt >= 2 && (s0 === bs.domSuit || s1 === bs.domSuit),
  );
  out[15] = Number(i32(bs.bRanks, r0) > 0 || i32(bs.bRanks, r1) > 0);
}

/**
 * @param {Float32Array} ctx
 * @param {FlopOrTurnBoard} visBoard
 */
function writeBoardContext(ctx, visBoard) {
  const bs = summarizeBoard(visBoard);
  ctx[28] = bs.maxRc >= 2 ? 1 : 0;
  ctx[29] = bs.maxSc >= 3 ? 1 : 0;
  ctx[30] = bs.maxSc === 2 ? 1 : 0;
  let maxConn = 0;
  for (let start = 0; start < 9; start += 1) {
    const cnt = popcount5((bs.bRmask >> start) & 0b11111);
    if (cnt > maxConn) maxConn = cnt;
  }
  const wheelCnt = popcount5(
    (bs.bRmask & 0b1111) | ((bs.bRmask >> 8) & 0b10000),
  );
  if (wheelCnt > maxConn) maxConn = wheelCnt;
  ctx[31] = maxConn / 4;
  ctx[32] = bs.bMaxR / 12;
}

/**
 * @param {Float32Array} ctx
 * @param {PreRiverState} sim
 * @param {SeatIndex} actor
 * @param {number} pfRaises
 * @param {readonly LegalAction[]} legal
 */
export function writeActionContext(ctx, sim, actor, pfRaises, legal) {
  ctx.fill(0);
  const bb = sim.bigBlind;
  ctx[sim.street] = 1;
  ctx[3 + seatAtOffset(actor - sim.button)] = 1;
  const toCall = Math.max(0, sim.currentBet - sim.streetBets[actor]);
  const potBb = sim.pot / bb;
  const { liveCount, maxOppStack } = summarizeTableSeats(sim, actor);
  const effBb = Math.min(seatStack(sim.seats[actor]) / bb, maxOppStack / bb);
  const spr = effBb / Math.max(potBb, 1);

  ctx[9] = Math.log1p(potBb) / 5;
  ctx[10] = Math.log1p(toCall / bb) / 5;
  ctx[11] = toCall / Math.max(sim.pot + toCall, 1);
  ctx[12] = Math.log1p(effBb) / 5;
  ctx[13] = Math.log1p(spr) / 4;
  ctx[14] = toCall > 0 ? 1 : 0;
  ctx[15] = Math.min(sim.raisesThisStreet, 4) / 4;
  ctx[16] = Math.min(pfRaises, 4) / 4;
  ctx[17] = liveCount / 6;
  ctx[18] = Number(isPreflopAggressor(sim.aggressors, actor));
  ctx[19] = Number(isLastAggressor(sim.aggressors, actor));
  for (const act of legal) ctx[20 + act.actionId] = 1;
  if (sim.street !== 0) {
    writeBoardContext(ctx, flopOrTurnBoard(sim.board, sim.street));
  }
}
