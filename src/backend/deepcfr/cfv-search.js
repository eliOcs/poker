import { lookupRingCache, storeRingCache } from "./preflop-search.js";
import { extractStreetLeafRanges, runSubgameDcfr } from "./river-search.js";
import { dispatchTwoWayTerminal } from "./river-terminals.js";
import { RIVER_PLAYERS_HU, buildCompletedStreetTree } from "./river-tree.js";
import { VISIBLE_BOARD_CARDS } from "./state.js";
import { evalTurnCfvLeaf, precomputeLeafCtx } from "./turn-cfv-net.js";

/**
 * @typedef {import("./river-ranges.js").StreetLeafRanges} StreetLeafRanges
 * @typedef {import("./river-search.js").DcfrOptions} DcfrOptions
 * @typedef {import("./river-terminals.js").TwoWayShowdownEvaluator} TwoWayShowdownEvaluator
 * @typedef {import("./river-tree.js").CompletedStreetInfo} CompletedStreetInfo
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {import("./state.js").ActionRecord} ActionRecord
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./turn-cfv-net.js").StreetComboPairs} StreetComboPairs
 * @typedef {import("./turn-cfv-net.js").TurnCfvNet} TurnCfvNet
 * @typedef {{ combos: StreetComboPairs, reaches: [Float32Array, Float32Array], boardFeats: Float32Array, clusters: Uint8Array, comboEmb: Float32Array }} StreetEntry
 * @typedef {{ key: string, leaf: StreetLeafRanges }} StreetLeafCacheEntry
 */

const CFV_DCFR_ITERS = 64;
const CFV_DCFR_WARMUP = 16;

/** @type {WeakMap<object, { ring: Array<StreetLeafCacheEntry | undefined>, cursor: number }>} */
const STREET_LEAF_CACHE = new WeakMap();

/** @param {Omit<StreetEntry, "reaches">} entry @param {TurnCfvNet} net @returns {DcfrOptions} */
export function cfvDcfrOptions(entry, net) {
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
    iters: CFV_DCFR_ITERS,
    warmup: CFV_DCFR_WARMUP,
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
  return [info.pot0, info.stacks0, board, actions].join("|");
}

/** @param {NLHEState} state @param {CompletedStreetInfo} info @param {object} cacheKey @param {() => { combos: StreetComboPairs, reaches: [Float32Array, Float32Array], opts: DcfrOptions }} buildSolve @returns {StreetLeafRanges} */
export function solveCompletedStreetWith(state, info, cacheKey, buildSolve) {
  const key = completedStreetKey(state, info);
  let cached = lookupRingCache(STREET_LEAF_CACHE, cacheKey, key);
  if (!cached) {
    const { combos, reaches, opts } = buildSolve();
    const { root, pathSteps } = buildCompletedStreetTree(state, info);
    runSubgameDcfr(root, reaches, combos.count, opts);
    const ranges = extractStreetLeafRanges(combos.count, reaches, pathSteps);
    cached = { key, leaf: { combos, ranges } };
    storeRingCache(STREET_LEAF_CACHE, cacheKey, cached);
  }
  return cached.leaf;
}

/** @param {NLHEState} state @param {CompletedStreetInfo} info @param {TurnCfvNet} net @param {() => StreetEntry} buildEntry @returns {StreetLeafRanges} */
export function solveCompletedStreet(state, info, net, buildEntry) {
  return solveCompletedStreetWith(state, info, net, () => {
    const entry = buildEntry();
    return {
      combos: entry.combos,
      reaches: entry.reaches,
      opts: cfvDcfrOptions(entry, net),
    };
  });
}
