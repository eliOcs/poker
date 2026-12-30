import { lookupRingCache, storeRingCache } from "./preflop-search.js";
import {
  extractStreetLeafRanges,
  guessActionWeights,
  runSubgameDcfr,
} from "./river-search.js";
import { dispatchTwoWayTerminal } from "./river-terminals.js";
import { RIVER_PLAYERS_HU, buildCompletedStreetTree } from "./river-tree.js";
import { VISIBLE_BOARD_CARDS } from "./state.js";
import { evalTurnCfvLeaf, precomputeLeafCtx } from "./turn-cfv-net.js";
import { at } from "./at.js";

/**
 * @typedef {import("./own-play.js").OwnPlay} OwnPlay
 * @typedef {import("./river-ranges.js").StreetLeafRanges} StreetLeafRanges
 * @typedef {import("./river-search.js").DcfrOptions} DcfrOptions
 * @typedef {import("./river-terminals.js").TwoWayShowdownEvaluator} TwoWayShowdownEvaluator
 * @typedef {import("./river-tree.js").CompletedStreetInfo} CompletedStreetInfo
 * @typedef {import("./river-tree.js").PathStep} PathStep
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {import("./state.js").ActionRecord} ActionRecord
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./turn-cfv-net.js").StreetComboPairs} StreetComboPairs
 * @typedef {import("./turn-cfv-net.js").TurnCfvNet} TurnCfvNet
 * @typedef {{ combos: StreetComboPairs, boardFeats: Float32Array, clusters: Uint8Array, comboEmb: Float32Array }} StreetBoardInputs
 * @typedef {{ key: string, leaf: StreetLeafRanges }} StreetLeafCacheEntry
 */

const CFV_DCFR_ITERS = 64;
const CFV_DCFR_WARMUP = 16;
export const LEAF_CFV_DCFR_ITERS = 32;
export const LEAF_CFV_DCFR_WARMUP = 8;

/** @type {WeakMap<object, { ring: Array<StreetLeafCacheEntry | undefined>, cursor: number }>} */
const STREET_LEAF_CACHE = new WeakMap();

/** @param {StreetBoardInputs} entry @param {TurnCfvNet} net @param {number} [iters] @param {number} [warmup] @returns {DcfrOptions} */
export function cfvDcfrOptions(
  entry,
  net,
  iters = CFV_DCFR_ITERS,
  warmup = CFV_DCFR_WARMUP,
) {
  const { combos, boardFeats, clusters, comboEmb } = entry;
  /** @type {Map<Extract<ShowdownNode, { arity: 2 }>, Float32Array>} */
  const ctxByNode = new Map();
  /** @type {TwoWayShowdownEvaluator} */
  const evalShowdown = (out, reaches, player, cMin, node) => {
    let ctx = ctxByNode.get(node);
    if (!ctx) {
      const leafSpr = node.effRemRatio / (1 + 2 * cMin);
      ctx = precomputeLeafCtx(boardFeats, leafSpr, net);
      ctxByNode.set(node, ctx);
    }
    evalTurnCfvLeaf(
      out,
      reaches,
      player,
      cMin,
      ctx,
      clusters,
      combos,
      net,
      comboEmb,
    );
  };
  return {
    iters,
    warmup,
    players: RIVER_PLAYERS_HU,
    evalLeaf: (node, reaches, player, out) => {
      dispatchTwoWayTerminal(out, node, reaches, player, combos, evalShowdown);
    },
  };
}

/** @param {ActionRecord} rec */
function encodeAction({ seat, street, action }) {
  const size = action.kind === "raise" ? action.to : "";
  return `${street}${seat}${action.kind}${size}`;
}

/** @param {NLHEState} state @param {CompletedStreetInfo} info */
function completedStreetKey(state, info) {
  const board = state.board.slice(0, VISIBLE_BOARD_CARDS[info.street]);
  const actions = state.history
    .filter((rec) => rec.street <= info.street)
    .map(encodeAction);
  return [info.viewer, info.pot0, info.stacks0, board, actions].join("|");
}

/**
 * What a player knows about the actions of finished streets: how it plays each
 * hand itself, and how the blueprint would play an opponent's hands.
 * @typedef {{ own: OwnPlay, opponent: (state: NLHEState, street: 1 | 2, actionIdx: number, combos: StreetComboPairs) => Float32Array | undefined }} PlayKnowledge
 */

/** @param {NLHEState} state @param {CompletedStreetInfo} info @param {object} entryRanges @param {PlayKnowledge} knowledge @param {() => { combos: StreetComboPairs, reaches: [Float32Array, Float32Array], opts: DcfrOptions }} buildSolve @returns {StreetLeafRanges} */
export function solveCompletedStreetWith(
  state,
  info,
  entryRanges,
  knowledge,
  buildSolve,
) {
  const key = completedStreetKey(state, info);
  let cached = lookupRingCache(STREET_LEAF_CACHE, entryRanges, key);
  if (!cached) {
    const { combos, reaches, opts } = buildSolve();
    const { count } = combos;
    const { root, pathSteps } = buildCompletedStreetTree(state, info);
    runSubgameDcfr(root, reaches, count, opts);
    /** @param {PathStep} step @param {number} idx */
    const weigh = (step, idx) => {
      const isOwn = at(info.seats, step.node.player) === info.viewer;
      const own = isOwn ? knowledge.own(state, info.street, idx) : undefined;
      if (own) return own;
      const second = knowledge.opponent(state, info.street, idx, combos);
      return guessActionWeights(step, count, second);
    };
    const ranges = extractStreetLeafRanges(count, reaches, pathSteps, weigh);
    cached = { key, leaf: { combos, ranges } };
    storeRingCache(STREET_LEAF_CACHE, entryRanges, cached);
  }
  return cached.leaf;
}
