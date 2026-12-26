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

/** @template T @param {() => T} make @returns {readonly [T, T]} */
const pair = (make) => [make(), make()];
const SW_ALL = pair(() => new Float32Array(FLOP_LIVE_CARDS));
const SW_PREF = pair(() => new Float32Array(FLOP_LIVE_CARDS));
const SW_GRP = pair(() => new Float32Array(FLOP_LIVE_CARDS));
const SW_OPPV = pair(() => new Float32Array(RIVER_COMBOS));
/** @type {readonly [Float32Array | undefined, Float32Array | undefined]} */
const NO_PREMS = [undefined, undefined];
/** @type {readonly [Uint8Array | undefined, Uint8Array | undefined]} */
const NO_BTS = [undefined, undefined];

/** @param {Int32Array} sti @param {Uint8Array} ca @param {Uint8Array} cb @param {readonly [Float32Array, Float32Array]} reaches @returns {readonly [number, number]} */
function accumulateBothRanges(sti, ca, cb, reaches) {
  const [all0, all1] = SW_ALL;
  const [opp0, opp1] = SW_OPPV;
  const [r0, r1] = reaches;
  all0.fill(0);
  all1.fill(0);
  let m0 = 0;
  let m1 = 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const fi = /** @type {number} */ (sti[i]);
    const a = /** @type {number} */ (ca[i]);
    const b = /** @type {number} */ (cb[i]);
    const v0 = /** @type {number} */ (r0[fi]);
    const v1 = /** @type {number} */ (r1[fi]);
    opp0[i] = v0;
    opp1[i] = v1;
    if (v0 !== 0) {
      m0 += v0;
      all0[a] = /** @type {number} */ (all0[a]) + v0;
      all0[b] = /** @type {number} */ (all0[b]) + v0;
    }
    if (v1 !== 0) {
      m1 += v1;
      all1[a] = /** @type {number} */ (all1[a]) + v1;
      all1[b] = /** @type {number} */ (all1[b]) + v1;
    }
  }
  return [m0, m1];
}

/** @param {Uint8Array} ca @param {Uint8Array} cb @param {number} start @param {number} end @returns {readonly [number, number]} */
function sumBothGroupMass(ca, cb, start, end) {
  const [grp0, grp1] = SW_GRP;
  const [opp0, opp1] = SW_OPPV;
  let gt0 = 0;
  let gt1 = 0;
  for (let i = start; i < end; i += 1) {
    const a = /** @type {number} */ (ca[i]);
    const b = /** @type {number} */ (cb[i]);
    const v0 = /** @type {number} */ (opp0[i]);
    const v1 = /** @type {number} */ (opp1[i]);
    if (v0 !== 0) {
      gt0 += v0;
      grp0[a] = /** @type {number} */ (grp0[a]) + v0;
      grp0[b] = /** @type {number} */ (grp0[b]) + v0;
    }
    if (v1 !== 0) {
      gt1 += v1;
      grp1[a] = /** @type {number} */ (grp1[a]) + v1;
      grp1[b] = /** @type {number} */ (grp1[b]) + v1;
    }
  }
  return [gt0, gt1];
}

/** @param {Uint8Array} ca @param {Uint8Array} cb @param {number} start @param {number} end */
function flushBothGroupMass(ca, cb, start, end) {
  const [pref0, pref1] = SW_PREF;
  const [grp0, grp1] = SW_GRP;
  const [opp0, opp1] = SW_OPPV;
  for (let i = start; i < end; i += 1) {
    const a = /** @type {number} */ (ca[i]);
    const b = /** @type {number} */ (cb[i]);
    const v0 = /** @type {number} */ (opp0[i]);
    const v1 = /** @type {number} */ (opp1[i]);
    if (v0 !== 0) {
      pref0[a] = /** @type {number} */ (pref0[a]) + v0;
      pref0[b] = /** @type {number} */ (pref0[b]) + v0;
      grp0[a] = grp0[b] = 0;
    }
    if (v1 !== 0) {
      pref1[a] = /** @type {number} */ (pref1[a]) + v1;
      pref1[b] = /** @type {number} */ (pref1[b]) + v1;
      grp1[a] = grp1[b] = 0;
    }
  }
}

/** @typedef {{ sti: Int32Array, ca: Uint8Array, cb: Uint8Array, scale: number, prems: readonly [Float32Array | undefined, Float32Array | undefined], bts: readonly [Uint8Array | undefined, Uint8Array | undefined] }} GroupScoreCtx */

/** @param {GroupScoreCtx} ctx @param {0 | 1} opp @param {number} start @param {number} end @param {number} oppMass @param {number} oppPrefSum @param {number} oppGrpSum @param {Float32Array} out */
function scoreSeatInGroup(
  ctx,
  opp,
  start,
  end,
  oppMass,
  oppPrefSum,
  oppGrpSum,
  out,
) {
  const seat = opp === 0 ? 1 : 0;
  const prem = ctx.prems[seat];
  const bt = ctx.bts[seat];
  const oppAll = SW_ALL[opp];
  const oppPref = SW_PREF[opp];
  const oppGrp = SW_GRP[opp];
  const oppV = SW_OPPV[opp];
  const { sti, ca, cb, scale } = ctx;
  const halfScale = 0.5 * scale;
  for (let i = start; i < end; i += 1) {
    const a = /** @type {number} */ (ca[i]);
    const b = /** @type {number} */ (cb[i]);
    const fi = /** @type {number} */ (sti[i]);
    const v = /** @type {number} */ (oppV[i]);
    const valid =
      oppMass -
      /** @type {number} */ (oppAll[a]) -
      /** @type {number} */ (oppAll[b]) +
      v;
    const win =
      oppPrefSum -
      /** @type {number} */ (oppPref[a]) -
      /** @type {number} */ (oppPref[b]);
    const tie =
      oppGrpSum -
      /** @type {number} */ (oppGrp[a]) -
      /** @type {number} */ (oppGrp[b]) +
      v;
    const p =
      prem && bt
        ? scale *
          /** @type {number} */ (prem[/** @type {number} */ (bt[fi])]) *
          valid
        : 0;
    out[fi] =
      /** @type {number} */ (out[fi]) + halfScale * (2 * win + tie - valid) + p;
  }
}

/** @param {number} bid @param {readonly [Float32Array, Float32Array]} reaches @param {FlopRunoutIndex} idx @param {number} scale @param {Float32Array} out0 @param {Float32Array} out1 @param {readonly [Float32Array, Float32Array]} [prems] @param {readonly [Uint8Array, Uint8Array]} [bts] */
export function showdownOneFlopBoardBoth(
  bid,
  reaches,
  idx,
  scale,
  out0,
  out1,
  prems,
  bts,
) {
  const sti = at(idx.sortedIdx, bid);
  const ca = at(idx.lc0, bid);
  const cb = at(idx.lc1, bid);
  const [m0, m1] = accumulateBothRanges(sti, ca, cb, reaches);
  if (m0 <= 1e-18 && m1 <= 1e-18) return;
  const gs = at(idx.grpStart, bid);
  const ge = at(idx.grpEnd, bid);
  const ng = atI32(idx.nGrps, bid);
  const ctx = {
    sti,
    ca,
    cb,
    scale,
    prems: prems ?? NO_PREMS,
    bts: bts ?? NO_BTS,
  };
  SW_PREF[0].fill(0);
  SW_GRP[0].fill(0);
  SW_PREF[1].fill(0);
  SW_GRP[1].fill(0);
  let pref0 = 0;
  let pref1 = 0;
  for (let g = 0; g < ng; g += 1) {
    const start = atI32(gs, g);
    const end = atI32(ge, g);
    const [gt0, gt1] = sumBothGroupMass(ca, cb, start, end);
    if (m1 > 1e-18) scoreSeatInGroup(ctx, 1, start, end, m1, pref1, gt1, out0);
    if (m0 > 1e-18) scoreSeatInGroup(ctx, 0, start, end, m0, pref0, gt0, out1);
    if (gt0 !== 0 || gt1 !== 0) {
      flushBothGroupMass(ca, cb, start, end);
      pref0 += gt0;
      pref1 += gt1;
    }
  }
}
