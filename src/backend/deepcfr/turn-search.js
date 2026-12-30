import { ALL_CARD_IDS } from "./cards.js";
import {
  LEAF_CFV_DCFR_ITERS,
  LEAF_CFV_DCFR_WARMUP,
  cfvDcfrOptions,
  solveCompletedStreetWith,
} from "./cfv-search.js";
import { injectContinuousBet } from "./continuous-sizing.js";
import {
  TURN_COMBOS,
  estimateTurnEntryRanges,
  projectStreetLeafRanges,
} from "./river-ranges.js";
import { solveSubgameDcfrPolicy } from "./river-search.js";
import {
  buildRiverSubgameTree,
  computeHuCompletedStreetInfo,
  identifyTurnSubgame,
} from "./river-tree.js";
import { DEFAULT_TURN_NET, buildTurnBoardClusters } from "./turn-cfv-net.js";
import { turnRiverPay115Options } from "./turn-river-pay115.js";
import { at } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./cfv-search.js").PlayKnowledge} PlayKnowledge
 * @typedef {import("./river-ranges.js").PreflopRanges} PreflopRanges
 * @typedef {import("./river-ranges.js").StreetLeafRanges} StreetLeafRanges
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {readonly [CardId, CardId, CardId, CardId]} FourCardBoard
 * @typedef {{ count: 1128, c0: CardId[], c1: CardId[], heroIdx: number }} TurnCombos
 */

/** @param {FourCardBoard} board4 @param {readonly [CardId, CardId]} hole @returns {TurnCombos} */
export function buildTurnCombos(board4, hole) {
  const dead = new Set(board4);
  /** @type {CardId[]} */
  const c0 = [];
  /** @type {CardId[]} */
  const c1 = [];
  const hLo = Math.min(...hole);
  const hHi = Math.max(...hole);
  let heroIdx = -1;
  for (let i = 0; i < ALL_CARD_IDS.length; i += 1) {
    const a = at(ALL_CARD_IDS, i);
    if (dead.has(a)) continue;
    for (let j = i + 1; j < ALL_CARD_IDS.length; j += 1) {
      const b = at(ALL_CARD_IDS, j);
      if (dead.has(b)) continue;
      if (a === hLo && b === hHi) heroIdx = c0.length;
      c0.push(a);
      c1.push(b);
    }
  }
  return { count: TURN_COMBOS, c0, c1, heroIdx };
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {PreflopRanges} preflopRanges @param {StreetLeafRanges} [huFlopLeaf] @returns {import("./river-search.js").SolvedDecision | undefined} */
export function refineTurnProbs(state, legal, preflopRanges, huFlopLeaf) {
  const info = identifyTurnSubgame(state);
  if (!info) return undefined;
  const [b0, b1, b2, b3] = state.board;
  /** @type {FourCardBoard} */
  const board4 = [b0, b1, b2, b3];
  const combos = buildTurnCombos(board4, state.hole[info.actingSeat]);
  const reaches = huFlopLeaf
    ? projectStreetLeafRanges(huFlopLeaf.combos, huFlopLeaf.ranges, combos)
    : estimateTurnEntryRanges(state, combos, info.seats, preflopRanges);
  const board = buildTurnBoardClusters(board4, combos);
  const sl = injectContinuousBet(
    state,
    info,
    legal,
    reaches,
    board.boardFeats,
    board.clusters,
    combos,
    DEFAULT_TURN_NET,
    board.comboEmb,
  );
  const { root, targetNode } = buildRiverSubgameTree(state, info, sl);
  const opts = turnRiverPay115Options(board4, reaches, combos);
  return solveSubgameDcfrPolicy(root, targetNode, reaches, combos, sl, opts);
}

/** @param {NLHEState} state @param {StreetLeafRanges | undefined} flop @param {PlayKnowledge} knowledge @returns {StreetLeafRanges | undefined} */
export function estimateHuTurnLeafRanges(state, flop, knowledge) {
  const info = computeHuCompletedStreetInfo(state, 2);
  if (!flop || !info) return undefined;
  return solveCompletedStreetWith(state, info, flop, knowledge, () => {
    const [b0, b1, b2, b3] = state.board;
    /** @type {FourCardBoard} */
    const board4 = [b0, b1, b2, b3];
    const combos = buildTurnCombos(board4, [0, 1]);
    const reaches = projectStreetLeafRanges(flop.combos, flop.ranges, combos);
    const board = buildTurnBoardClusters(board4, combos);
    return {
      combos,
      reaches,
      opts: cfvDcfrOptions(
        { combos, ...board },
        DEFAULT_TURN_NET,
        LEAF_CFV_DCFR_ITERS,
        LEAF_CFV_DCFR_WARMUP,
      ),
    };
  });
}
