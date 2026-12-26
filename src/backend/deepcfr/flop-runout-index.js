import { ALL_CARD_IDS, evaluateHand5to7 } from "./cards.js";
import { RIVER_COMBOS } from "./river-ranges.js";
import { TURN_LIVE_CARDS, groupSortedBoard } from "./turn-river-index.js";
import { at, atI32, atU8 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./turn-river-index.js").BoardShowdownIndex} BoardShowdownIndex
 * @typedef {readonly [CardId, CardId, CardId]} ThreeCardBoard
 * @typedef {BoardShowdownIndex & { turnOrder: Int32Array }} FlopRunoutIndex
 */

export const FLOP_LIVE_CARDS = 49;
export const RIVERS_PER_TURN = 4;
export const TURN_CHANCE_DENOM = 45;
const FLOP_CACHE_CAP = 16;

/** @type {Array<{ key: string, idx: FlopRunoutIndex } | undefined>} */
const FLOP_INDEX_CACHE = Array.from({ length: FLOP_CACHE_CAP });
let flopCacheCursor = 0;

const RAW_SCORE = new Int32Array(RIVER_COMBOS);
const RAW_FLOP = new Int32Array(RIVER_COMBOS);
const RAW_A = new Uint8Array(RIVER_COMBOS);
const RAW_B = new Uint8Array(RIVER_COMBOS);
const SORT_ORDER = new Int32Array(RIVER_COMBOS);
const PAIR_TO_FLOP = new Int32Array(FLOP_LIVE_CARDS * FLOP_LIVE_CARDS);
for (let a = 0, idx = 0; a < FLOP_LIVE_CARDS; a += 1) {
  for (let b = a + 1; b < FLOP_LIVE_CARDS; b += 1) {
    PAIR_TO_FLOP[a * FLOP_LIVE_CARDS + b] = idx++;
  }
}

/** @param {Int32Array} suitCnt @param {number} rankMask @param {CardId} ca @param {CardId} cb @param {number} flushMin */
function compareRunoutCards(suitCnt, rankMask, ca, cb, flushMin) {
  const sa = atI32(suitCnt, ca & 3);
  const sb = atI32(suitCnt, cb & 3);
  const fa = sa >= flushMin ? 2 : sa === flushMin - 1 ? 1 : 0;
  const fb = sb >= flushMin ? 2 : sb === flushMin - 1 ? 1 : 0;
  if (fa !== fb) return fb - fa;
  const pa = (rankMask >> (ca >> 2)) & 1;
  const pb = (rankMask >> (cb >> 2)) & 1;
  return pa !== pb ? pb - pa : (ca >> 2) - (cb >> 2);
}

/** @param {readonly CardId[]} live @param {number} t @param {Int32Array} suitCnt @param {number} rankMask3 */
function selectStratifiedRivers(live, t, suitCnt, rankMask3) {
  const tc = at(live, t);
  const sCnt4 = Int32Array.from(suitCnt);
  sCnt4[tc & 3] = atI32(sCnt4, tc & 3) + 1;
  const rankMask4 = rankMask3 | (1 << (tc >> 2));
  const rem = Array.from({ length: FLOP_LIVE_CARDS }, (_, r) => r).filter(
    (r) => r !== t,
  );
  rem.sort((a, b) =>
    compareRunoutCards(sCnt4, rankMask4, at(live, a), at(live, b), 3),
  );
  const stride = TURN_LIVE_CARDS / RIVERS_PER_TURN;
  const offset = (t * 5) % stride;
  return Array.from({ length: RIVERS_PER_TURN }, (_, s) =>
    at(rem, s * stride + offset),
  );
}

/** @param {ThreeCardBoard} board3 @param {readonly CardId[]} live @param {number} t @param {number} rLocal @param {FlopRunoutIndex} idx @param {number} bid */
function appendFlopBoard(board3, live, t, rLocal, idx, bid) {
  const seven = [
    board3[0],
    board3[0],
    ...board3,
    at(live, t),
    at(live, rLocal),
  ];
  for (let a = 0, k = 0; a < FLOP_LIVE_CARDS; a += 1) {
    if (a === t || a === rLocal) continue;
    seven[0] = at(live, a);
    const base = a * FLOP_LIVE_CARDS;
    for (let b = a + 1; b < FLOP_LIVE_CARDS; b += 1) {
      if (b === t || b === rLocal) continue;
      seven[1] = at(live, b);
      RAW_SCORE[k] = evaluateHand5to7(seven);
      RAW_FLOP[k] = atI32(PAIR_TO_FLOP, base + b);
      RAW_A[k] = a;
      RAW_B[k] = b;
      SORT_ORDER[k] = k++;
    }
  }
  SORT_ORDER.sort((i, j) => atI32(RAW_SCORE, i) - atI32(RAW_SCORE, j));
  const sti = new Int32Array(RIVER_COMBOS);
  const ca = new Uint8Array(RIVER_COMBOS);
  const cb = new Uint8Array(RIVER_COMBOS);
  const we = new Int32Array(RIVER_COMBOS);
  const ls = new Int32Array(RIVER_COMBOS);
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const o = atI32(SORT_ORDER, i);
    sti[i] = atI32(RAW_FLOP, o);
    ca[i] = atU8(RAW_A, o);
    cb[i] = atU8(RAW_B, o);
  }
  const grouped = groupSortedBoard(RAW_SCORE, SORT_ORDER, we, ls);
  idx.sortedIdx.push(sti);
  idx.lc0.push(ca);
  idx.lc1.push(cb);
  idx.winEnd.push(we);
  idx.loseStart.push(ls);
  idx.grpStart.push(grouped.grpStart);
  idx.grpEnd.push(grouped.grpEnd);
  idx.nGrps[bid] = grouped.nGrps;
}

/** @param {ThreeCardBoard} board3 @returns {FlopRunoutIndex} */
export function buildFlopRunoutIndex(board3) {
  const key = `${board3[0]},${board3[1]},${board3[2]}`;
  for (const entry of FLOP_INDEX_CACHE)
    if (entry?.key === key) return entry.idx;
  const dead = new Set(board3);
  const live = ALL_CARD_IDS.filter((c) => !dead.has(c));
  const suitCnt = new Int32Array(4);
  let rankMask3 = 0;
  for (const c of board3) {
    suitCnt[c & 3] = atI32(suitCnt, c & 3) + 1;
    rankMask3 |= 1 << (c >> 2);
  }
  const order = Array.from({ length: FLOP_LIVE_CARDS }, (_, t) => t).sort(
    (a, b) =>
      compareRunoutCards(suitCnt, rankMask3, at(live, a), at(live, b), 2),
  );
  /** @type {FlopRunoutIndex} */
  const idx = {
    sortedIdx: [],
    lc0: [],
    lc1: [],
    winEnd: [],
    loseStart: [],
    grpStart: [],
    grpEnd: [],
    nGrps: new Int32Array(FLOP_LIVE_CARDS * RIVERS_PER_TURN),
    turnOrder: new Int32Array(order),
  };
  for (let t = 0; t < FLOP_LIVE_CARDS; t += 1) {
    const rivers = selectStratifiedRivers(live, t, suitCnt, rankMask3);
    for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
      appendFlopBoard(
        board3,
        live,
        t,
        at(rivers, s),
        idx,
        t * RIVERS_PER_TURN + s,
      );
    }
  }
  FLOP_INDEX_CACHE[flopCacheCursor] = { key, idx };
  flopCacheCursor = (flopCacheCursor + 1) % FLOP_CACHE_CAP;
  return idx;
}
