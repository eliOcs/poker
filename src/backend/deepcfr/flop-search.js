import { fileURLToPath } from "node:url";
import { ALL_CARD_IDS } from "./cards.js";
import {
  LEAF_CFV_DCFR_ITERS,
  LEAF_CFV_DCFR_WARMUP,
  cfvDcfrOptions,
  solveCompletedStreetWith,
} from "./cfv-search.js";
import { injectContinuousBet } from "./continuous-sizing.js";
import { popcount5, summarizeBoard } from "./river-range-features.js";
import { FLOP_COMBOS, estimateFlopEntryRanges } from "./river-ranges.js";
import { solveSubgameDcfrPolicy } from "./river-search.js";
import {
  buildRiverSubgameTree,
  computeHuCompletedStreetInfo,
  identifyFlopSubgame,
} from "./river-tree.js";
import { buildStreetBoardInputs, loadTurnCfvNet } from "./turn-cfv-net.js";
import { at, atI32 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./cfv-search.js").PlayKnowledge} PlayKnowledge
 * @typedef {import("./river-ranges.js").PreflopRanges} PreflopRanges
 * @typedef {import("./river-ranges.js").StreetLeafRanges} StreetLeafRanges
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./turn-cfv-net.js").TurnCfvNet} TurnCfvNet
 * @typedef {readonly [CardId, CardId, CardId]} ThreeCardBoard
 * @typedef {{ count: 1176, c0: CardId[], c1: CardId[], heroIdx: number }} FlopCombos
 */

const FLOP_CFV_MAGIC = Buffer.from("FCFV01\0\0", "ascii");
const FLOP_NET = loadTurnCfvNet(
  fileURLToPath(new URL("./flop-cfv-net.bin", import.meta.url)),
  FLOP_CFV_MAGIC,
);

/** @param {ThreeCardBoard} board3 @param {readonly [CardId, CardId]} hole @returns {FlopCombos} */
export function buildFlopCombos(board3, hole) {
  const dead = new Set(board3);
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
  return { count: FLOP_COMBOS, c0, c1, heroIdx };
}

/** @param {ThreeCardBoard} board3 @param {FlopCombos} combos @param {TurnCfvNet} [net] */
export function buildFlopBoardClusters(board3, combos, net = FLOP_NET) {
  const vis = /** @type {[CardId, CardId, CardId]} */ ([...board3]);
  const bs = summarizeBoard(vis);
  let conn = 0;
  for (let s = 0; s < 9; s += 1) {
    if (popcount5((bs.bRmask >> s) & 0b11111) >= 3) conn += 1;
  }
  if (popcount5((bs.bRmask & 0b1111) | ((bs.bRmask >> 8) & 0b10000)) >= 3) {
    conn += 1;
  }
  const minR = Math.min(...board3.map((c) => c >> 2));
  const boardFeats = Float32Array.of(
    bs.maxSc / 3,
    Number(bs.maxSc === 2),
    bs.maxRc / 3,
    Number(bs.maxRc >= 2),
    bs.bMaxR / 12,
    minR / 12,
    Math.min(conn, 5) / 5,
    Number(atI32(bs.bRanks, 12) > 0),
  );
  return buildStreetBoardInputs(vis, bs, boardFeats, combos, net);
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {PreflopRanges} preflopRanges @returns {import("./river-search.js").SolvedDecision | undefined} */
export function refineFlopProbs(state, legal, preflopRanges) {
  const info = identifyFlopSubgame(state);
  if (!info) return undefined;
  /** @type {ThreeCardBoard} */
  const board3 = [state.board[0], state.board[1], state.board[2]];
  const combos = buildFlopCombos(board3, state.hole[info.actingSeat]);
  const reaches = estimateFlopEntryRanges(
    state,
    combos,
    info.seats,
    preflopRanges,
  );
  const board = buildFlopBoardClusters(board3, combos);
  const sl = injectContinuousBet(
    state,
    info,
    legal,
    reaches,
    board.boardFeats,
    board.clusters,
    combos,
    FLOP_NET,
    board.comboEmb,
  );
  const { root, targetNode } = buildRiverSubgameTree(state, info, sl);
  const opts = cfvDcfrOptions({ combos, ...board }, FLOP_NET);
  return solveSubgameDcfrPolicy(root, targetNode, reaches, combos, sl, opts);
}

/** @param {NLHEState} state @param {PreflopRanges} preflopRanges @param {PlayKnowledge} knowledge @returns {StreetLeafRanges | undefined} */
export function estimateHuFlopLeafRanges(state, preflopRanges, knowledge) {
  const info = computeHuCompletedStreetInfo(state, 1);
  if (!info) return undefined;
  return solveCompletedStreetWith(state, info, preflopRanges, knowledge, () => {
    /** @type {ThreeCardBoard} */
    const board3 = [state.board[0], state.board[1], state.board[2]];
    const combos = buildFlopCombos(board3, [0, 1]);
    const reaches = estimateFlopEntryRanges(
      state,
      combos,
      info.seats,
      preflopRanges,
    );
    const board = buildFlopBoardClusters(board3, combos);
    return {
      combos,
      reaches,
      opts: cfvDcfrOptions(
        { combos, ...board },
        FLOP_NET,
        LEAF_CFV_DCFR_ITERS,
        LEAF_CFV_DCFR_WARMUP,
      ),
    };
  });
}
