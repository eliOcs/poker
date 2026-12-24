import { ALL_CARD_IDS } from "./cards.js";
import { injectContinuousBet } from "./continuous-sizing.js";
import { TURN_COMBOS, estimateTurnEntryRanges } from "./river-ranges.js";
import { solveSubgameDcfrPolicy } from "./river-search.js";
import { dispatchTwoWayTerminal } from "./river-terminals.js";
import {
  RIVER_PLAYERS_HU,
  buildRiverSubgameTree,
  identifyTurnSubgame,
} from "./river-tree.js";
import {
  DEFAULT_TURN_NET,
  buildTurnBoardClusters,
  evalTurnCfvLeaf,
  precomputeLeafCtx,
} from "./turn-cfv-net.js";
import { at } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {readonly [CardId, CardId, CardId, CardId]} FourCardBoard
 * @typedef {{ count: 1128, c0: CardId[], c1: CardId[], heroIdx: number }} TurnCombos
 */

const TURN_DCFR_ITERS = 48;
const TURN_DCFR_WARMUP = 8;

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

/** @param {NLHEState} state @param {LegalAction[]} legal @param {readonly [Float32Array, Float32Array]} [huPreflopRanges] @returns {{ probs: Float32Array, legal: LegalAction[] } | undefined} */
export function refineTurnProbs(state, legal, huPreflopRanges) {
  const info = identifyTurnSubgame(state);
  if (!info) return undefined;
  const [b0, b1, b2, b3] = state.board;
  /** @type {FourCardBoard} */
  const board4 = [b0, b1, b2, b3];
  const combos = buildTurnCombos(board4, state.hole[info.actingSeat]);
  const reaches = estimateTurnEntryRanges(
    state,
    combos,
    info.seats,
    huPreflopRanges,
  );
  const { boardFeats, clusters } = buildTurnBoardClusters(board4, combos);
  const sl = injectContinuousBet(
    state,
    info,
    legal,
    reaches,
    boardFeats,
    clusters,
    combos,
    DEFAULT_TURN_NET,
  );
  const { root, targetNode } = buildRiverSubgameTree(state, info, sl);
  /** @type {Map<Extract<ShowdownNode, { arity: 2 }>, Float32Array>} */
  const ctxProjByNode = new Map();
  return solveSubgameDcfrPolicy(root, targetNode, reaches, combos, sl, {
    iters: TURN_DCFR_ITERS,
    warmup: TURN_DCFR_WARMUP,
    players: RIVER_PLAYERS_HU,
    evalLeaf: (node, r, p, out) => {
      dispatchTwoWayTerminal(
        out,
        node,
        r,
        p,
        combos,
        (o, huReaches, player, cMin, sdNode) => {
          let ctxProj = ctxProjByNode.get(sdNode);
          if (!ctxProj) {
            ctxProj = precomputeLeafCtx(
              boardFeats,
              sdNode.effRemRatio / (1 + 2 * cMin),
            );
            ctxProjByNode.set(sdNode, ctxProj);
          }
          evalTurnCfvLeaf(
            o,
            huReaches,
            player,
            cMin,
            ctxProj,
            clusters,
            combos,
          );
        },
      );
    },
  });
}
