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

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-ranges.js").BoardCombos} BoardCombos
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {readonly [CardId, CardId, CardId, CardId]} FourCardBoard
 * @typedef {{ count: 1128, c0: CardId[], c1: CardId[], heroIdx: number, pairIdx: Int32Array }} TurnCombos
 * @typedef {{ card: CardId, weight: number, combos: BoardCombos, turnIdx: Int32Array }} RiverRunout
 * @typedef {{ runouts: RiverRunout[], comboWeightDenom: Float32Array }} RunoutBundle
 */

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
/** @param {FourCardBoard} board4 @param {TurnCombos} tc @returns {RunoutBundle} */
function buildRiverRunouts(board4, tc) {
  const dead = new Set(board4);
  const rem = ALL_CARD_IDS.filter((c) => !dead.has(c));
  const weight = 1 / TURN_NUM_RIVERS;
  const runouts = Array.from({ length: TURN_NUM_RIVERS }, (_, k) => {
    const idx = Math.floor(((k + 0.5) * rem.length) / TURN_NUM_RIVERS);
    const card = itemAt(rem, idx);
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
  const heroEv = solveSubgameDcfr(root, targetNode, reaches, combos, {
    iters: 10,
    warmup: 3,
    players: RIVER_PLAYERS_HU,
    evalLeaf: (node, r, p, out) => {
      dispatchTwoWayTerminal(out, node, r, p, combos, (o, rOpp, half) => {
        evalShowdownRunouts(o, rOpp, half, runouts);
      });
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
