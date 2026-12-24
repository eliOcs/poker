import { dispatchTwoWayTerminal } from "./river-terminals.js";
import { RIVER_PLAYERS_HU } from "./river-tree.js";
import { evalTurnCfvLeaf, precomputeLeafCtx } from "./turn-cfv-net.js";

/**
 * @typedef {import("./river-search.js").DcfrOptions} DcfrOptions
 * @typedef {import("./river-terminals.js").TwoWayShowdownEvaluator} TwoWayShowdownEvaluator
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {import("./turn-cfv-net.js").StreetComboPairs} StreetComboPairs
 * @typedef {import("./turn-cfv-net.js").TurnCfvNet} TurnCfvNet
 * @typedef {{ combos: StreetComboPairs, boardFeats: Float32Array, clusters: Uint8Array }} StreetCfvContext
 */

const CFV_DCFR_ITERS = 48;
const CFV_DCFR_WARMUP = 8;

/** @param {StreetCfvContext} entry @param {TurnCfvNet} net @returns {DcfrOptions} */
export function cfvDcfrOptions({ combos, boardFeats, clusters }, net) {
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
    evalTurnCfvLeaf(out, reaches, player, cMin, ctx, clusters, combos, net);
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
