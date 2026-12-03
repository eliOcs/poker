import { ALL_CARD_IDS } from "./cards.js";
import {
  NUM_CARDS,
  RIVER_COMBOS,
  TURN_COMBOS,
  buildBoardCombos,
  estimateTurnEntryRanges,
} from "./river-ranges.js";
import { applyPiklRegularization, solveSubgameDcfr } from "./river-search.js";
import {
  dispatchTwoWayTerminal,
  evalTwoWayShowdown,
} from "./river-terminals.js";
import {
  RIVER_PLAYERS_HU,
  buildRiverSubgameTree,
  identifyTurnSubgame,
} from "./river-tree.js";
import {
  createMiniRiverState,
  evalMiniRiverAcrossRunouts,
} from "./turn-mini-river.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-ranges.js").BoardCombos} BoardCombos
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./turn-mini-river.js").MiniRiverState} MiniRiverState
 * @typedef {readonly [CardId, CardId, CardId, CardId]} FourCardBoard
 * @typedef {{ count: 1128, c0: CardId[], c1: CardId[], heroIdx: number, pairIdx: Int32Array }} TurnCombos
 * @typedef {{ card: CardId, weight: number, combos: BoardCombos, turnIdx: Int32Array }} RiverRunout
 * @typedef {{ runouts: RiverRunout[], comboWeightDenom: Float32Array }} RunoutBundle
 */

const REMAINING_RIVERS = 48;
const TURN_NUM_RIVERS = 6;
const R_REACH = new Float32Array(RIVER_COMBOS);
const TMP_R_EV = new Float32Array(RIVER_COMBOS);

/** @param {Float32Array | Int32Array} a @param {number} i */
function numAt(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`TypedArray index ${i}`);
  return v;
}

/** @template T @param {readonly T[]} a @param {number} i @returns {T} */
function itemAt(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`Array index ${i}`);
  return v;
}

/** @param {FourCardBoard} board4 @param {readonly [CardId, CardId]} hole @returns {TurnCombos} */
function buildTurnCombos(board4, hole) {
  const dead = new Set(board4);
  /** @type {CardId[]} */
  const c0 = [];
  /** @type {CardId[]} */
  const c1 = [];
  const pairIdx = new Int32Array(NUM_CARDS * NUM_CARDS).fill(-1);
  const [hLo, hHi] = hole[0] < hole[1] ? hole : [hole[1], hole[0]];
  let heroIdx = -1;
  for (let i = 0; i < ALL_CARD_IDS.length; i += 1) {
    const a = itemAt(ALL_CARD_IDS, i);
    if (dead.has(a)) continue;
    for (let j = i + 1; j < ALL_CARD_IDS.length; j += 1) {
      const b = itemAt(ALL_CARD_IDS, j);
      if (dead.has(b)) continue;
      if (a === hLo && b === hHi) heroIdx = c0.length;
      pairIdx[a * NUM_CARDS + b] = c0.length;
      c0.push(a);
      c1.push(b);
    }
  }
  if (c0.length !== TURN_COMBOS || heroIdx < 0)
    throw new Error("Invalid turn board or hero hole card collision");
  return { count: TURN_COMBOS, c0, c1, heroIdx, pairIdx };
}

/** @param {FourCardBoard} board4 @param {CardId} card @param {Set<number>} flushSuits @param {Uint8Array} rankPresent @param {number} maxRank */
function riverTextureBucket(board4, card, flushSuits, rankPresent, maxRank) {
  const rank = card >> 2;
  if (flushSuits.has(card & 3)) return 0;
  if (rankPresent[rank] === 1) return 1;
  let near = 0;
  for (const b of board4) if (Math.abs((b >> 2) - rank) <= 2) near += 1;
  if (near >= 2) return 2;
  return rank > maxRank || rank >= 9 ? 3 : 4;
}

/** @param {FourCardBoard} board4 @returns {CardId[][]} */
function partitionRiverBuckets(board4) {
  const dead = new Set(board4);
  const suitCnt = new Int32Array(4);
  const rankPresent = new Uint8Array(13);
  let maxRank = -1;
  for (const c of board4) {
    suitCnt[c & 3] = numAt(suitCnt, c & 3) + 1;
    rankPresent[c >> 2] = 1;
    if (c >> 2 > maxRank) maxRank = c >> 2;
  }
  /** @type {Set<number>} */
  const flushSuits = new Set();
  for (let s = 0; s < 4; s += 1) if (numAt(suitCnt, s) >= 2) flushSuits.add(s);
  /** @type {CardId[][]} */
  const buckets = [[], [], [], [], []];
  for (const c of ALL_CARD_IDS) {
    if (dead.has(c)) continue;
    itemAt(
      buckets,
      riverTextureBucket(board4, c, flushSuits, rankPresent, maxRank),
    ).push(c);
  }
  return buckets.filter((b) => b.length > 0);
}

/** @param {number[]} counts @param {CardId[][]} nonEmpty @param {number} targetK @param {1 | -1} delta */
function findBucketToAdjust(counts, nonEmpty, targetK, delta) {
  let best = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < counts.length; i += 1) {
    const cnt = itemAt(counts, i);
    const len = itemAt(nonEmpty, i).length;
    if (delta < 0 ? cnt <= 1 : cnt >= len) continue;
    const ideal = (len / REMAINING_RIVERS) * targetK;
    const score = delta < 0 ? cnt - ideal : ideal - cnt;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/** @param {FourCardBoard} board4 @returns {{ card: CardId, weight: number }[]} */
export function selectStratifiedRivers(board4) {
  const nonEmpty = partitionRiverBuckets(board4);
  const counts = nonEmpty.map((b) =>
    Math.max(1, Math.round((b.length / REMAINING_RIVERS) * TURN_NUM_RIVERS)),
  );
  let total = counts.reduce((acc, n) => acc + n, 0);
  while (total !== TURN_NUM_RIVERS) {
    const delta = total > TURN_NUM_RIVERS ? -1 : 1;
    const idx = findBucketToAdjust(counts, nonEmpty, TURN_NUM_RIVERS, delta);
    if (idx < 0) {
      throw new Error("Unable to allocate stratified river runouts");
    }
    counts[idx] = itemAt(counts, idx) + delta;
    total += delta;
  }
  /** @type {{ card: CardId, weight: number }[]} */
  const reps = [];
  for (let b = 0; b < nonEmpty.length; b += 1) {
    const arr = itemAt(nonEmpty, b);
    const k = itemAt(counts, b);
    const weight = arr.length / (REMAINING_RIVERS * k);
    for (let j = 0; j < k; j += 1) {
      const idx = Math.floor(((j + 0.5) * arr.length) / k);
      reps.push({ card: itemAt(arr, idx), weight });
    }
  }
  return reps;
}

/** @param {FourCardBoard} board4 @param {TurnCombos} tc @returns {RunoutBundle} */
function buildRiverRunouts(board4, tc) {
  const runouts = selectStratifiedRivers(board4).map(({ card, weight }) => {
    const combos = buildBoardCombos([...board4, card]);
    const turnIdx = new Int32Array(RIVER_COMBOS);
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      const key = itemAt(combos.c0, i) * NUM_CARDS + itemAt(combos.c1, i);
      turnIdx[i] = numAt(tc.pairIdx, key);
    }
    return { card, weight, combos, turnIdx };
  });
  const comboWeightDenom = new Float32Array(TURN_COMBOS);
  for (let i = 0; i < TURN_COMBOS; i += 1) {
    const [a, b] = [itemAt(tc.c0, i), itemAt(tc.c1, i)];
    let wSum = 0;
    for (const ro of runouts)
      if (ro.card !== a && ro.card !== b) wSum += ro.weight;
    if (wSum <= 0) throw new Error("Turn combo blocked every river runout");
    comboWeightDenom[i] = 1 / wSum;
  }
  return { runouts, comboWeightDenom };
}

/** @param {Float32Array} outEv @param {Float32Array} rOpp @param {number} halfTotal @param {RunoutBundle} bundle */
function evalShowdownRunouts(outEv, rOpp, halfTotal, bundle) {
  outEv.fill(0, 0, TURN_COMBOS);
  for (const ro of bundle.runouts) {
    for (let i = 0; i < RIVER_COMBOS; i += 1)
      R_REACH[i] = numAt(rOpp, numAt(ro.turnIdx, i));
    if (!evalTwoWayShowdown(TMP_R_EV, R_REACH, halfTotal, ro.combos)) continue;
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      const ti = numAt(ro.turnIdx, i);
      outEv[ti] = numAt(outEv, ti) + ro.weight * numAt(TMP_R_EV, i);
    }
  }
  for (let i = 0; i < TURN_COMBOS; i += 1)
    outEv[i] = numAt(outEv, i) * numAt(bundle.comboWeightDenom, i);
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Float32Array} blueprintProbs @returns {Float32Array | undefined} */
export function refineTurnProbs(state, legal, blueprintProbs) {
  if (legal.length <= 1) return undefined;
  const info = identifyTurnSubgame(state);
  if (!info) return undefined;
  const [b0, b1, b2, b3] = state.board;
  /** @type {FourCardBoard} */
  const board4 = [b0, b1, b2, b3];
  const combos = buildTurnCombos(board4, state.hole[info.actingSeat]);
  const reaches = estimateTurnEntryRanges(state, combos, info.seats);
  const runouts = buildRiverRunouts(board4, combos);
  const { root, targetNode } = buildRiverSubgameTree(state, info, legal);
  /** @type {Map<Extract<ShowdownNode, { arity: 2 }>, MiniRiverState>} */
  const miniByNode = new Map();
  const heroEv = solveSubgameDcfr(root, targetNode, reaches, combos, {
    iters: 10,
    warmup: 3,
    players: RIVER_PLAYERS_HU,
    evalLeaf: (node, r, p, out, leafCtx) => {
      dispatchTwoWayTerminal(
        out,
        node,
        r,
        p,
        combos,
        (o, huReaches, player, cMin, sdNode) => {
          if (sdNode.effRemRatio < 0) {
            throw new Error("Negative effective remaining stack ratio");
          }
          if (sdNode.effRemRatio === 0) {
            evalShowdownRunouts(
              o,
              huReaches[player === 0 ? 1 : 0],
              0.5 + cMin,
              runouts,
            );
            return;
          }
          let mini = miniByNode.get(sdNode);
          if (!mini) {
            mini = createMiniRiverState(
              runouts.runouts.length,
              cMin,
              sdNode.effRemRatio,
            );
            miniByNode.set(sdNode, mini);
          }
          evalMiniRiverAcrossRunouts(
            o,
            huReaches,
            mini,
            runouts,
            player,
            leafCtx,
          );
        },
      );
    },
  });
  if (!heroEv) return undefined;
  return applyPiklRegularization(
    legal,
    blueprintProbs,
    heroEv,
    state,
    info,
    4,
    8,
  );
}
