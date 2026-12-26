import { ALL_CARD_IDS, evaluateHand5to7 } from "./cards.js";
import { RIVER_COMBOS } from "./river-ranges.js";
import { at, atF32, atI32, atU8 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {readonly [CardId, CardId, CardId, CardId]} FourCardBoard
 * @typedef {{
 *   sortedTurnIdx: Int32Array[],
 *   lc0: Uint8Array[],
 *   lc1: Uint8Array[],
 *   winEnd: Int32Array[],
 *   loseStart: Int32Array[],
 *   grpStart: Int32Array[],
 *   grpEnd: Int32Array[],
 *   nGrps: Int32Array,
 *   riverOrder: Int32Array,
 * }} TurnRiverIndex
 * @typedef {{ kind: "decision" | "fold" | "showdown", actor: -1 | 0 | 1, stake: number, children: number[] }} CompactRiverNode
 * @typedef {{ nodes: CompactRiverNode[], rowOff: Int32Array, totalRows: number }} CompactRiverTree
 */

const RIVER_BETS = [0.5, 1.0];
const RIVER_RAISES = [1.0];

export const TURN_LIVE_CARDS = 48;
export const RIVER_CHANCE_DENOM = 44;
const BOARD_CACHE_CAP = 16;

/** @type {Array<{ key: string, idx: TurnRiverIndex } | undefined>} */
const BOARD_INDEX_CACHE = Array.from({ length: BOARD_CACHE_CAP });
let boardCacheCursor = 0;

const SW_CARD_ALL = new Float32Array(TURN_LIVE_CARDS);
const SW_CARD_PREF = new Float32Array(TURN_LIVE_CARDS);
const SW_CARD_GRP = new Float32Array(TURN_LIVE_CARDS);
const SW_OPPV = new Float32Array(RIVER_COMBOS);
const RAW_SCORE = new Int32Array(RIVER_COMBOS);
const RAW_TURN = new Int32Array(RIVER_COMBOS);
const RAW_A = new Uint8Array(RIVER_COMBOS);
const RAW_B = new Uint8Array(RIVER_COMBOS);
const SORT_ORDER = new Int32Array(RIVER_COMBOS);

/** @param {FourCardBoard} board4 */
function boardCacheKey(board4) {
  return `${board4[0]},${board4[1]},${board4[2]},${board4[3]}`;
}

/** @param {FourCardBoard} board4 @returns {CardId[]} */
function collectLiveCards(board4) {
  const dead = new Set(board4);
  /** @type {CardId[]} */
  const live = [];
  for (let i = 0; i < ALL_CARD_IDS.length; i += 1) {
    const c = at(ALL_CARD_IDS, i);
    if (!dead.has(c)) live.push(c);
  }
  return live;
}

/** @returns {Int32Array} */
function buildPairToTurnMap() {
  const map = new Int32Array(TURN_LIVE_CARDS * TURN_LIVE_CARDS);
  let idx = 0;
  for (let a = 0; a < TURN_LIVE_CARDS; a += 1) {
    for (let b = a + 1; b < TURN_LIVE_CARDS; b += 1) {
      map[a * TURN_LIVE_CARDS + b] = idx;
      idx += 1;
    }
  }
  return map;
}

const PAIR_TO_TURN = buildPairToTurnMap();

/** @param {FourCardBoard} board4 @param {readonly CardId[]} live @param {number} r */
function evaluateSingleRiver(board4, live, r) {
  /** @type {CardId[]} */
  const seven = [
    board4[0],
    board4[0],
    board4[0],
    board4[1],
    board4[2],
    board4[3],
    at(live, r),
  ];
  let k = 0;
  for (let a = 0; a < TURN_LIVE_CARDS; a += 1) {
    if (a === r) continue;
    seven[0] = at(live, a);
    const base = a * TURN_LIVE_CARDS;
    for (let b = a + 1; b < TURN_LIVE_CARDS; b += 1) {
      if (b === r) continue;
      seven[1] = at(live, b);
      RAW_SCORE[k] = evaluateHand5to7(seven);
      RAW_TURN[k] = atI32(PAIR_TO_TURN, base + b);
      RAW_A[k] = a;
      RAW_B[k] = b;
      SORT_ORDER[k] = k;
      k += 1;
    }
  }
  SORT_ORDER.sort((i, j) => atI32(RAW_SCORE, i) - atI32(RAW_SCORE, j));
}

/** @param {Int32Array} winEnd @param {Int32Array} loseStart */
function groupSortedRiver(winEnd, loseStart) {
  /** @type {number[]} */
  const gs = [];
  /** @type {number[]} */
  const ge = [];
  let g = 0;
  while (g < RIVER_COMBOS) {
    const sc = atI32(RAW_SCORE, atI32(SORT_ORDER, g));
    let end = g + 1;
    while (
      end < RIVER_COMBOS &&
      atI32(RAW_SCORE, atI32(SORT_ORDER, end)) === sc
    ) {
      end += 1;
    }
    gs.push(g);
    ge.push(end);
    for (let i = g; i < end; i += 1) {
      winEnd[i] = g;
      loseStart[i] = end;
    }
    g = end;
  }
  return {
    grpStart: new Int32Array(gs),
    grpEnd: new Int32Array(ge),
    nGrps: gs.length,
  };
}

/** @param {FourCardBoard} board4 @param {readonly CardId[]} live */
function buildStratifiedRiverOrder(board4, live) {
  const suitCnt = new Int32Array(4);
  for (let i = 0; i < 4; i += 1) {
    const su = at(board4, i) & 3;
    suitCnt[su] = atI32(suitCnt, su) + 1;
  }
  const order = Array.from({ length: TURN_LIVE_CARDS }, (_, r) => r);
  order.sort((a, b) => {
    const ca = at(live, a);
    const cb = at(live, b);
    const fa = Number(atI32(suitCnt, ca & 3) >= 2);
    const fb = Number(atI32(suitCnt, cb & 3) >= 2);
    return fa !== fb ? fb - fa : (ca >> 2) - (cb >> 2);
  });
  return new Int32Array(order);
}

/** @param {FourCardBoard} board4 @returns {TurnRiverIndex} */
export function buildTurnRiverIndex(board4) {
  const key = boardCacheKey(board4);
  for (const entry of BOARD_INDEX_CACHE) {
    if (entry && entry.key === key) return entry.idx;
  }
  const live = collectLiveCards(board4);
  /** @type {Int32Array[]} */
  const sortedTurnIdx = [];
  /** @type {Uint8Array[]} */
  const lc0 = [];
  /** @type {Uint8Array[]} */
  const lc1 = [];
  /** @type {Int32Array[]} */
  const winEnd = [];
  /** @type {Int32Array[]} */
  const loseStart = [];
  /** @type {Int32Array[]} */
  const grpStart = [];
  /** @type {Int32Array[]} */
  const grpEnd = [];
  const nGrps = new Int32Array(TURN_LIVE_CARDS);

  for (let r = 0; r < TURN_LIVE_CARDS; r += 1) {
    evaluateSingleRiver(board4, live, r);
    const sti = new Int32Array(RIVER_COMBOS);
    const ca = new Uint8Array(RIVER_COMBOS);
    const cb = new Uint8Array(RIVER_COMBOS);
    const we = new Int32Array(RIVER_COMBOS);
    const ls = new Int32Array(RIVER_COMBOS);
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      const o = atI32(SORT_ORDER, i);
      sti[i] = atI32(RAW_TURN, o);
      ca[i] = atU8(RAW_A, o);
      cb[i] = atU8(RAW_B, o);
    }
    const grouped = groupSortedRiver(we, ls);
    sortedTurnIdx.push(sti);
    lc0.push(ca);
    lc1.push(cb);
    winEnd.push(we);
    loseStart.push(ls);
    grpStart.push(grouped.grpStart);
    grpEnd.push(grouped.grpEnd);
    nGrps[r] = grouped.nGrps;
  }

  const idx = {
    sortedTurnIdx,
    lc0,
    lc1,
    winEnd,
    loseStart,
    grpStart,
    grpEnd,
    nGrps,
    riverOrder: buildStratifiedRiverOrder(board4, live),
  };
  BOARD_INDEX_CACHE[boardCacheCursor] = { key, idx };
  boardCacheCursor = (boardCacheCursor + 1) % BOARD_CACHE_CAP;
  return idx;
}

/** @param {Uint8Array} ca @param {Uint8Array} cb @param {number} start @param {number} end */
function accumulateGroupCards(ca, cb, start, end) {
  let grpTot = 0;
  for (let i = start; i < end; i += 1) {
    const rv = atF32(SW_OPPV, i);
    if (rv === 0) continue;
    grpTot += rv;
    const a = atU8(ca, i);
    const b = atU8(cb, i);
    SW_CARD_GRP[a] = atF32(SW_CARD_GRP, a) + rv;
    SW_CARD_GRP[b] = atF32(SW_CARD_GRP, b) + rv;
  }
  return grpTot;
}

/** @param {Uint8Array} ca @param {Uint8Array} cb @param {number} start @param {number} end */
function flushGroupCards(ca, cb, start, end) {
  for (let i = start; i < end; i += 1) {
    const rv = atF32(SW_OPPV, i);
    if (rv === 0) continue;
    const a = atU8(ca, i);
    const b = atU8(cb, i);
    SW_CARD_PREF[a] = atF32(SW_CARD_PREF, a) + rv;
    SW_CARD_PREF[b] = atF32(SW_CARD_PREF, b) + rv;
    SW_CARD_GRP[a] = 0;
    SW_CARD_GRP[b] = 0;
  }
}

/** @param {number} r @param {Float32Array} oppTurn @param {TurnRiverIndex} idx @param {number} scale @param {Float32Array} outTurn @param {Float32Array} [prem] @param {Uint8Array} [meB] */
export function showdownOneRiver(r, oppTurn, idx, scale, outTurn, prem, meB) {
  const sti = at(idx.sortedTurnIdx, r);
  const ca = at(idx.lc0, r);
  const cb = at(idx.lc1, r);
  SW_CARD_ALL.fill(0);
  let oppMass = 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const ov = atF32(oppTurn, atI32(sti, i));
    SW_OPPV[i] = ov;
    if (ov === 0) continue;
    oppMass += ov;
    const a = atU8(ca, i);
    const b = atU8(cb, i);
    SW_CARD_ALL[a] = atF32(SW_CARD_ALL, a) + ov;
    SW_CARD_ALL[b] = atF32(SW_CARD_ALL, b) + ov;
  }
  if (oppMass <= 1e-18) return;
  const gs = at(idx.grpStart, r);
  const ge = at(idx.grpEnd, r);
  const ng = atI32(idx.nGrps, r);
  SW_CARD_PREF.fill(0);
  SW_CARD_GRP.fill(0);
  let prefix = 0;
  const halfScale = 0.5 * scale;
  for (let g = 0; g < ng; g += 1) {
    const start = atI32(gs, g);
    const end = atI32(ge, g);
    const grpTot = accumulateGroupCards(ca, cb, start, end);
    for (let i = start; i < end; i += 1) {
      const a = atU8(ca, i);
      const b = atU8(cb, i);
      const ri = atF32(SW_OPPV, i);
      const valid =
        oppMass - atF32(SW_CARD_ALL, a) - atF32(SW_CARD_ALL, b) + ri;
      const win = prefix - atF32(SW_CARD_PREF, a) - atF32(SW_CARD_PREF, b);
      const tie = grpTot - atF32(SW_CARD_GRP, a) - atF32(SW_CARD_GRP, b) + ri;
      const ti = atI32(sti, i);
      const pv = prem && meB ? scale * atF32(prem, atU8(meB, i)) * valid : 0;
      outTurn[ti] =
        atF32(outTurn, ti) + halfScale * (2 * win + tie - valid) + pv;
    }
    if (grpTot !== 0) {
      flushGroupCards(ca, cb, start, end);
      prefix += grpTot;
    }
  }
}

/** @param {number} spr @param {number} baseC @param {number} pot @param {readonly number[]} fracs */
function collectTargets(spr, baseC, pot, fracs) {
  const maxExtra = spr - baseC;
  /** @type {number[]} */
  const targets = [];
  for (const f of fracs) {
    if (f * pot < 0.85 * maxExtra) targets.push(baseC + f * pot);
  }
  targets.push(spr);
  return targets;
}

/** @param {number} spr @param {number} c0 @param {number} c1 @param {number} myC @param {number} oppC @param {number} nRaises @param {boolean} facedBet */
function nextTargets(spr, c0, c1, myC, oppC, nRaises, facedBet) {
  if (!facedBet) return collectTargets(spr, myC, 1 + c0 + c1, RIVER_BETS);
  return oppC < spr - 1e-6 && nRaises < 2
    ? collectTargets(spr, oppC, 1 + 2 * oppC, RIVER_RAISES)
    : [];
}

/** @param {number} spr @returns {CompactRiverTree} */
export function buildCompactRiverTree(spr) {
  /** @type {CompactRiverNode[]} */
  const nodes = [];
  /** @param {CompactRiverNode} n */
  const push = (n) => nodes.push(n) - 1;
  /** @param {number} stake */
  const sd = (stake) =>
    push({ kind: "showdown", actor: -1, stake, children: [] });
  /** @param {0 | 1} actor @param {number} c0 @param {number} c1 @param {number} nRaises @param {boolean} facedBet @param {boolean} actedOnce @returns {number} */
  function build(actor, c0, c1, nRaises, facedBet, actedOnce) {
    const id = push({ kind: "decision", actor, stake: 0, children: [] });
    /** @type {0 | 1} */
    const opp = actor === 0 ? 1 : 0;
    const myC = actor === 0 ? c0 : c1;
    const oppC = actor === 0 ? c1 : c0;
    const kids = facedBet
      ? [
          push({ kind: "fold", actor: opp, stake: 0.5 + myC, children: [] }),
          sd(0.5 + oppC),
        ]
      : [actedOnce ? sd(0.5 + c0) : build(opp, c0, c1, nRaises, false, true)];
    for (const nc of nextTargets(spr, c0, c1, myC, oppC, nRaises, facedBet)) {
      kids.push(
        build(
          opp,
          actor === 0 ? nc : c0,
          actor === 1 ? nc : c1,
          nRaises + 1,
          true,
          true,
        ),
      );
    }
    at(nodes, id).children = kids;
    return id;
  }
  build(0, 0, 0, 0, false, false);
  const rowOff = new Int32Array(nodes.length);
  let totalRows = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    const nd = at(nodes, i);
    if (nd.kind === "decision") {
      rowOff[i] = totalRows;
      totalRows += nd.children.length;
    }
  }
  return { nodes, rowOff, totalRows };
}
