import { fileURLToPath } from "node:url";
import { ALL_CARD_IDS, evaluateHand5to7 } from "./cards.js";
import { injectContinuousBet } from "./continuous-sizing.js";
import {
  buildStreetHandStrengthMap,
  popcount5,
  summarizeBoard,
} from "./river-range-features.js";
import {
  FLOP_COMBOS,
  NUM_CARDS,
  estimateFlopEntryRanges,
} from "./river-ranges.js";
import { solveSubgameDcfrPolicy } from "./river-search.js";
import { dispatchTwoWayTerminal } from "./river-terminals.js";
import {
  RIVER_PLAYERS_HU,
  buildRiverSubgameTree,
  identifyFlopSubgame,
} from "./river-tree.js";
import {
  comboDrawClass,
  evalTurnCfvLeaf,
  loadTurnCfvNet,
  precomputeLeafCtx,
} from "./turn-cfv-net.js";
import { at, atCard, atF32, atI32 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {readonly [CardId, CardId, CardId]} ThreeCardBoard
 * @typedef {{ count: 1176, c0: CardId[], c1: CardId[], heroIdx: number }} FlopCombos
 */

const FLOP_CFV_MAGIC = Buffer.from("FCFV01\0\0", "ascii");
const FLOP_NET = loadTurnCfvNet(
  fileURLToPath(new URL("./flop-cfv-net.bin", import.meta.url)),
  FLOP_CFV_MAGIC,
);
const FLOP_DCFR_ITERS = 48;
const FLOP_DCFR_WARMUP = 8;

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

/** @param {ThreeCardBoard} board3 @param {FlopCombos} combos */
export function buildFlopBoardClusters(board3, combos) {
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
  const hsMap = buildStreetHandStrengthMap(vis);
  const clusters = new Uint8Array(FLOP_COMBOS);
  /** @type {CardId[]} */
  const cards = [board3[0], board3[0], ...board3];
  for (let i = 0; i < FLOP_COMBOS; i += 1) {
    const a = atCard(combos.c0, i);
    const b = atCard(combos.c1, i);
    cards[0] = a;
    cards[1] = b;
    const hsBin = Math.min(
      15,
      Math.floor(atF32(hsMap, a * NUM_CARDS + b) * 16),
    );
    clusters[i] = hsBin * 4 + comboDrawClass(bs, a, b, evaluateHand5to7(cards));
  }
  return { boardFeats, clusters };
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {readonly [Float32Array, Float32Array]} [huPreflopRanges] @returns {{ probs: Float32Array, legal: LegalAction[] } | undefined} */
export function refineFlopProbs(state, legal, huPreflopRanges) {
  const info = identifyFlopSubgame(state);
  if (!info) return undefined;
  /** @type {ThreeCardBoard} */
  const board3 = [state.board[0], state.board[1], state.board[2]];
  const combos = buildFlopCombos(board3, state.hole[info.actingSeat]);
  const reaches = estimateFlopEntryRanges(
    state,
    combos,
    info.seats,
    huPreflopRanges,
  );
  const { boardFeats, clusters } = buildFlopBoardClusters(board3, combos);
  const sl = injectContinuousBet(
    state,
    info,
    legal,
    reaches,
    boardFeats,
    clusters,
    combos,
    FLOP_NET,
  );
  const { root, targetNode } = buildRiverSubgameTree(state, info, sl);
  /** @type {Map<Extract<ShowdownNode, { arity: 2 }>, Float32Array>} */
  const ctxProjByNode = new Map();
  return solveSubgameDcfrPolicy(root, targetNode, reaches, combos, sl, {
    iters: FLOP_DCFR_ITERS,
    warmup: FLOP_DCFR_WARMUP,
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
              FLOP_NET,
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
            FLOP_NET,
          );
        },
      );
    },
  });
}
