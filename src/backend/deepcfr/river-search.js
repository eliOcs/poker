import {
  FLOP_COMBOS,
  RIVER_COMBOS,
  buildRiverCombos,
  estimateRiverEntryRanges,
  normalizeRangeInPlace,
  projectStreetLeafRanges,
} from "./river-ranges.js";
import { evalRiverTerminal } from "./river-terminals.js";
import {
  RIVER_PLAYERS_HU,
  RIVER_PLAYERS_MW,
  buildRiverSubgameTree,
  identifyRiverSubgame,
} from "./river-tree.js";
import { NUM_ACTIONS } from "./state.js";
import { at, atCard, atF32 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-ranges.js").ComboCount} ComboCount
 * @typedef {import("./river-ranges.js").PreflopRanges} PreflopRanges
 * @typedef {import("./river-ranges.js").StreetLeafRanges} StreetLeafRanges
 * @typedef {import("./river-tree.js").DecisionNode} DecisionNode
 * @typedef {import("./river-tree.js").FoldNode} FoldNode
 * @typedef {import("./river-tree.js").PathStep} PathStep
 * @typedef {import("./river-tree.js").RiverNode} RiverNode
 * @typedef {import("./river-tree.js").RiverPlayer} RiverPlayer
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {{ count: ComboCount, c0: readonly CardId[], c1: readonly CardId[], heroIdx: number }} SubgameCombos
 * @typedef {(node: FoldNode | ShowdownNode, reaches: RiverReaches, player: RiverPlayer, outEv: Float32Array) => void} LeafEvaluator
 * @typedef {(node: FoldNode | ShowdownNode, reaches: [Float32Array, Float32Array], out0: Float32Array, out1: Float32Array) => void} DualLeafEvaluator
 * @typedef {{ probs: Float32Array, legal: LegalAction[], handPlay: Float32Array }} SolvedDecision - `handPlay` holds how often each hand takes each legal action
 * @typedef {{ iters: number, warmup: number, players: readonly RiverPlayer[], onIter?: (iter: number) => void } & ({ evalLeaf: LeafEvaluator, evalBoth?: undefined } | { evalBoth: DualLeafEvaluator, evalLeaf?: undefined })} DcfrOptions
 */

const DCFR_ITERS_HU = 256;
const DCFR_WARMUP_HU = 64;
const DCFR_ITERS_MW = 32;
const DCFR_WARMUP_MW = 8;
const MAX_CFR_DEPTH = 24;
const MAX_NODE_ACTIONS = 8;
const MIN_VILLAIN_MASS = 1e-12;
const RANGE_TREMBLING_EPS = 0.08;
const MISPLAY_RATE = 0.01;

const REACH_BUFS = Array.from(
  { length: MAX_CFR_DEPTH },
  () => new Float32Array(FLOP_COMBOS),
);
const EV_BUFS = Array.from(
  { length: MAX_CFR_DEPTH },
  () => new Float32Array(FLOP_COMBOS),
);
const STRAT_BUFS = Array.from(
  { length: MAX_CFR_DEPTH },
  () => new Float32Array(MAX_NODE_ACTIONS * FLOP_COMBOS),
);
const CHILD_EV_BUFS = Array.from({ length: MAX_CFR_DEPTH }, () =>
  Array.from({ length: MAX_NODE_ACTIONS }, () => new Float32Array(FLOP_COMBOS)),
);
const CHILD_EV_BUFS1 = Array.from({ length: MAX_CFR_DEPTH }, () =>
  Array.from({ length: MAX_NODE_ACTIONS }, () => new Float32Array(FLOP_COMBOS)),
);
const REGRET_SUM = new Float32Array(FLOP_COMBOS);
const ROOT_EV = new Float32Array(FLOP_COMBOS);
const ROOT_EV1 = new Float32Array(FLOP_COMBOS);
/** @type {number} */
let activeCombos = RIVER_COMBOS;

/**
 * Direct typed-array reads in the inner DCFR vector loops keep them fast and
 * off V8's signed 32-bit coverage counter at 256 river iterations.
 * @param {Float32Array} dst
 * @param {Float32Array} reach
 * @param {Float32Array} strat
 * @param {number} base
 */
function scaleReach(dst, reach, strat, base) {
  for (let i = 0; i < activeCombos; i += 1) {
    dst[i] =
      /** @type {number} */ (reach[i]) *
      /** @type {number} */ (strat[base + i]);
  }
}

/**
 * @param {Float32Array} dst
 * @param {Float32Array} src
 */
function addInPlace(dst, src) {
  for (let i = 0; i < activeCombos; i += 1) {
    dst[i] = /** @type {number} */ (dst[i]) + /** @type {number} */ (src[i]);
  }
}

/**
 * @param {Float32Array} dst
 * @param {Float32Array} strat
 * @param {number} base
 * @param {Float32Array} childEv
 */
function addWeightedEv(dst, strat, base, childEv) {
  for (let i = 0; i < activeCombos; i += 1) {
    dst[i] =
      /** @type {number} */ (dst[i]) +
      /** @type {number} */ (strat[base + i]) *
        /** @type {number} */ (childEv[i]);
  }
}

/**
 * @param {Float32Array} values
 * @param {number} numActions
 * @param {Float32Array} outStrat
 */
function regretMatchInto(values, numActions, outStrat) {
  REGRET_SUM.fill(0);
  for (let a = 0; a < numActions; a += 1) {
    const base = a * activeCombos;
    for (let i = 0; i < activeCombos; i += 1) {
      const r = /** @type {number} */ (values[base + i]);
      if (r > 0) REGRET_SUM[i] = /** @type {number} */ (REGRET_SUM[i]) + r;
    }
  }
  const uniform = 1 / numActions;
  for (let a = 0; a < numActions; a += 1) {
    const base = a * activeCombos;
    for (let i = 0; i < activeCombos; i += 1) {
      const sum = /** @type {number} */ (REGRET_SUM[i]);
      const r = /** @type {number} */ (values[base + i]);
      outStrat[base + i] = sum > 0 ? (r > 0 ? r / sum : 0) : uniform;
    }
  }
}

/**
 * @param {DecisionNode} node
 * @param {Float32Array} myReach
 * @param {Float32Array} strat
 * @param {Float32Array[]} childEvs
 * @param {number} posDisc
 * @param {number} stratW
 * @param {Float32Array} outEv
 */
function updateTraverserRegrets(
  node,
  myReach,
  strat,
  childEvs,
  posDisc,
  stratW,
  outEv,
) {
  const numActions = node.children.length;
  outEv.fill(0);
  for (let a = 0; a < numActions; a += 1) {
    addWeightedEv(outEv, strat, a * activeCombos, at(childEvs, a));
  }

  const reg = node.regrets;
  for (let a = 0; a < numActions; a += 1) {
    const base = a * activeCombos;
    const ce = at(childEvs, a);
    for (let i = 0; i < activeCombos; i += 1) {
      const delta =
        /** @type {number} */ (ce[i]) - /** @type {number} */ (outEv[i]);
      const next = /** @type {number} */ (reg[base + i]) * posDisc + delta;
      reg[base + i] = next > 0 ? next : 0;
    }
  }

  if (stratW <= 0) return;
  const ss = node.stratSum;
  for (let a = 0; a < numActions; a += 1) {
    const base = a * activeCombos;
    for (let i = 0; i < activeCombos; i += 1) {
      ss[base + i] =
        /** @type {number} */ (ss[base + i]) +
        stratW *
          /** @type {number} */ (myReach[i]) *
          /** @type {number} */ (strat[base + i]);
    }
  }
}

/**
 * @typedef {[Float32Array, Float32Array] | [Float32Array, Float32Array, Float32Array]} RiverReaches
 * @typedef {{ reaches: RiverReaches, traverser: RiverPlayer, posDisc: number, stratW: number, evalLeaf: LeafEvaluator }} TraverseCtx
 * @typedef {{ reaches: [Float32Array, Float32Array], posDisc: number, stratW: number, evalBoth: DualLeafEvaluator }} DualTraverseCtx
 */

/**
 * A two-way river only has players 0 and 1 to reach.
 * @param {RiverReaches} reaches
 * @param {RiverPlayer} player
 */
function reachAt(reaches, player) {
  return at(reaches, player);
}

/** @param {RiverReaches} reaches @param {RiverPlayer} player @param {Float32Array} nextReach */
function setReach(reaches, player, nextReach) {
  const prev = reachAt(reaches, player);
  reaches[player] = nextReach;
  return prev;
}

/** @param {RiverReaches} reaches @param {RiverPlayer} player @param {Float32Array} nextReach @param {() => void} fn */
function withReplacedReach(reaches, player, nextReach, fn) {
  const prev = setReach(reaches, player, nextReach);
  fn();
  setReach(reaches, player, prev);
}

/** @param {DecisionNode} node @param {RiverReaches} reaches @param {Float32Array} strat @param {number} depth @param {Float32Array} outEv @param {(child: RiverNode, childOut: Float32Array) => void} visit */
function sumOpponentChildren(node, reaches, strat, depth, outEv, visit) {
  const nextR = at(REACH_BUFS, depth);
  const childEv = at(EV_BUFS, depth);
  const oppR = reachAt(reaches, node.player);
  for (let a = 0; a < node.children.length; a += 1) {
    scaleReach(nextR, oppR, strat, a * activeCombos);
    withReplacedReach(reaches, node.player, nextR, () => {
      visit(at(node.children, a), childEv);
    });
    if (a === 0) outEv.set(childEv.subarray(0, activeCombos));
    else addInPlace(outEv, childEv);
  }
}

/** @param {RiverNode} node @param {RiverReaches} reaches @param {RiverPlayer} player @param {LeafEvaluator} evalLeaf @param {Float32Array} outEv @param {(decision: DecisionNode) => void} onDecision */
function dispatchRiverNode(node, reaches, player, evalLeaf, outEv, onDecision) {
  if (node.kind !== "decision") {
    evalLeaf(node, reaches, player, outEv);
    return;
  }
  onDecision(node);
}

/** @param {RiverNode} node @param {TraverseCtx} ctx @param {number} depth @param {Float32Array} outEv */
function dcfrTraverse(node, ctx, depth, outEv) {
  dispatchRiverNode(
    node,
    ctx.reaches,
    ctx.traverser,
    ctx.evalLeaf,
    outEv,
    (decision) => {
      const strat = at(STRAT_BUFS, depth);
      regretMatchInto(decision.regrets, decision.children.length, strat);
      if (decision.player !== ctx.traverser) {
        sumOpponentChildren(
          decision,
          ctx.reaches,
          strat,
          depth,
          outEv,
          (c, out) => {
            dcfrTraverse(c, ctx, depth + 1, out);
          },
        );
        return;
      }
      const nextR = at(REACH_BUFS, depth);
      const childEvs = at(CHILD_EV_BUFS, depth);
      const myR = reachAt(ctx.reaches, ctx.traverser);
      for (let a = 0; a < decision.children.length; a += 1) {
        scaleReach(nextR, myR, strat, a * activeCombos);
        withReplacedReach(ctx.reaches, ctx.traverser, nextR, () => {
          dcfrTraverse(
            at(decision.children, a),
            ctx,
            depth + 1,
            at(childEvs, a),
          );
        });
      }
      updateTraverserRegrets(
        decision,
        myR,
        strat,
        childEvs,
        ctx.posDisc,
        ctx.stratW,
        outEv,
      );
    },
  );
}

/** @param {RiverNode} node @param {DualTraverseCtx} ctx @param {number} depth @param {Float32Array} out0 @param {Float32Array} out1 */
function dcfrTraverseBoth(node, ctx, depth, out0, out1) {
  if (node.kind !== "decision") {
    ctx.evalBoth(node, ctx.reaches, out0, out1);
    return;
  }
  const strat = at(STRAT_BUFS, depth);
  const nextR = at(REACH_BUFS, depth);
  const actor = node.player;
  const actorR = reachAt(ctx.reaches, actor);
  const childEvs0 = at(CHILD_EV_BUFS, depth);
  const childEvs1 = at(CHILD_EV_BUFS1, depth);
  regretMatchInto(node.regrets, node.children.length, strat);
  for (let a = 0; a < node.children.length; a += 1) {
    scaleReach(nextR, actorR, strat, a * activeCombos);
    withReplacedReach(ctx.reaches, actor, nextR, () => {
      dcfrTraverseBoth(
        at(node.children, a),
        ctx,
        depth + 1,
        at(childEvs0, a),
        at(childEvs1, a),
      );
    });
  }
  const [ownEvs, oppEvs, ownOut, oppOut] =
    actor === 0
      ? [childEvs0, childEvs1, out0, out1]
      : [childEvs1, childEvs0, out1, out0];
  updateTraverserRegrets(
    node,
    actorR,
    strat,
    ownEvs,
    ctx.posDisc,
    ctx.stratW,
    ownOut,
  );
  oppOut.fill(0, 0, activeCombos);
  for (let a = 0; a < node.children.length; a += 1) {
    addInPlace(oppOut, at(oppEvs, a));
  }
}

/**
 * @param {SubgameCombos} combos
 * @param {Float32Array} oppReach
 */
function sumDisjointOppMass(combos, oppReach) {
  const heroIdx = combos.heroIdx;
  const hc0 = atCard(combos.c0, heroIdx);
  const hc1 = atCard(combos.c1, heroIdx);
  let mass = 0;
  for (let i = 0; i < activeCombos; i += 1) {
    const a = atCard(combos.c0, i);
    const b = atCard(combos.c1, i);
    if (a === hc0 || a === hc1 || b === hc0 || b === hc1) continue;
    mass += atF32(oppReach, i);
  }
  return mass;
}

/** @param {SubgameCombos} combos @param {RiverReaches} reaches @param {RiverPlayer} hero */
function sumOpponentProductMass(combos, reaches, hero) {
  if (reaches.length === 2) {
    return sumDisjointOppMass(combos, reaches[hero === 0 ? 1 : 0]);
  }
  const rU = reaches[hero === 0 ? 1 : 0];
  const rV = reaches[hero === 2 ? 1 : 2];
  return sumDisjointOppMass(combos, rU) * sumDisjointOppMass(combos, rV);
}

/** @param {DecisionNode} node @param {DecisionNode} target @param {SubgameCombos} combos @param {RiverReaches} reaches @param {number} depth @returns {number} */
function findTargetVillainMass(node, target, combos, reaches, depth) {
  if (node === target) {
    return sumOpponentProductMass(combos, reaches, target.player);
  }
  const strat = at(STRAT_BUFS, depth);
  const nextR = at(REACH_BUFS, depth);
  const actorR = reachAt(reaches, node.player);
  regretMatchInto(node.stratSum, node.children.length, strat);
  let found = -1;
  for (let a = 0; a < node.children.length; a += 1) {
    const child = at(node.children, a);
    if (child.kind !== "decision") continue;
    scaleReach(nextR, actorR, strat, a * activeCombos);
    withReplacedReach(reaches, node.player, nextR, () => {
      const m = findTargetVillainMass(
        child,
        target,
        combos,
        reaches,
        depth + 1,
      );
      if (m >= 0) found = m;
    });
    if (found >= 0) return found;
  }
  return -1;
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {PreflopRanges} preflopRanges @param {StreetLeafRanges} [huTurnLeaf] @returns {SolvedDecision | undefined} */
export function refineRiverProbs(state, legal, preflopRanges, huTurnLeaf) {
  const info = identifyRiverSubgame(state);
  if (!info) return undefined;

  const actingSeat = info.actingSeat;
  const combos = buildRiverCombos(state.board, state.hole[actingSeat]);
  const reaches =
    huTurnLeaf && info.seats.length === 2
      ? projectStreetLeafRanges(huTurnLeaf.combos, huTurnLeaf.ranges, combos)
      : estimateRiverEntryRanges(state, combos, info.seats, preflopRanges);
  const { root, targetNode } = buildRiverSubgameTree(state, info, legal);
  const mw = info.seats.length === 3;
  return solveSubgameDcfrPolicy(root, targetNode, reaches, combos, legal, {
    iters: mw ? DCFR_ITERS_MW : DCFR_ITERS_HU,
    warmup: mw ? DCFR_WARMUP_MW : DCFR_WARMUP_HU,
    players: mw ? RIVER_PLAYERS_MW : RIVER_PLAYERS_HU,
    evalLeaf: (node, r, p, out) => {
      evalRiverTerminal(out, node, r, p, combos);
    },
  });
}

/** @param {DecisionNode} root @param {RiverReaches} reaches @param {number} comboCount @param {DcfrOptions} opts */
export function runSubgameDcfr(root, reaches, comboCount, opts) {
  activeCombos = comboCount;
  for (let t = 1; t <= opts.iters; t += 1) {
    if (opts.onIter) opts.onIter(t);
    const t15 = Math.pow(t, 1.5);
    const posDisc = t15 / (t15 + 1);
    const stratW = t > opts.warmup ? t * t * t : 0;
    if (opts.evalBoth) {
      const ctx = {
        reaches: /** @type {[Float32Array, Float32Array]} */ (reaches),
        posDisc,
        stratW,
        evalBoth: opts.evalBoth,
      };
      dcfrTraverseBoth(root, ctx, 0, ROOT_EV, ROOT_EV1);
      continue;
    }
    for (const traverser of opts.players) {
      const ctx = {
        reaches,
        traverser,
        posDisc,
        stratW,
        evalLeaf: opts.evalLeaf,
      };
      dcfrTraverse(root, ctx, 0, ROOT_EV);
    }
  }
}

/** @param {Float32Array} weights @param {number} numActions @param {number} actionIdx @param {number} stride @param {number} i */
function actionShare(weights, numActions, actionIdx, stride, i) {
  let sum = 0;
  for (let a = 0; a < numActions; a += 1) sum += atF32(weights, a * stride + i);
  return sum > 0 ? atF32(weights, actionIdx * stride + i) / sum : undefined;
}

/** @param {PathStep} step @param {number} stride @param {number} i */
export function observedActionProb({ node, matchIdx }, stride, i) {
  const k = node.children.length;
  return (
    actionShare(node.stratSum, k, matchIdx, stride, i) ??
    actionShare(node.regrets, k, matchIdx, stride, i) ??
    1 / k
  );
}

/**
 * How likely a player is to take an action that it knows it takes with
 * probability `p`. Hands it hardly ever plays this way stay possible.
 * @param {number} p
 * @param {number} numActions
 */
export function knownActionWeight(p, numActions) {
  return (1 - MISPLAY_RATE) * p + MISPLAY_RATE / numActions;
}

/** @param {number} p @param {number} numActions */
export function temperedActionWeight(p, numActions) {
  return Math.sqrt(
    (1 - RANGE_TREMBLING_EPS) * p + RANGE_TREMBLING_EPS / numActions,
  );
}

/**
 * How likely an opponent, who may play like neither the search nor the
 * blueprint, is to take an action with each hand.
 * @param {PathStep} step
 * @param {number} comboCount
 * @param {Float32Array} [blueprintPlay]
 */
export function guessActionWeights(step, comboCount, blueprintPlay) {
  const numActions = step.node.children.length;
  return Float32Array.from({ length: comboCount }, (_, c) => {
    const p = observedActionProb(step, comboCount, c);
    const second = blueprintPlay ? atF32(blueprintPlay, c) : p;
    return temperedActionWeight((p + second) / 2, numActions);
  });
}

/** @param {number} comboCount @param {readonly [Float32Array, Float32Array]} entryReaches @param {PathStep[]} pathSteps @param {(step: PathStep, actionIdx: number) => Float32Array} weigh - How likely each hand is to take an action @returns {[Float32Array, Float32Array]} */
export function extractStreetLeafRanges(
  comboCount,
  entryReaches,
  pathSteps,
  weigh,
) {
  /** @type {[Float32Array, Float32Array]} */
  const ranges = [entryReaches[0].slice(), entryReaches[1].slice()];
  for (const [i, step] of pathSteps.entries()) {
    const dst = at(ranges, step.node.player);
    const weights = weigh(step, i);
    for (let c = 0; c < comboCount; c += 1) {
      dst[c] = atF32(dst, c) * atF32(weights, c);
    }
  }
  for (const range of ranges) normalizeRangeInPlace(range);
  return ranges;
}

/** @param {Float32Array} weights @param {number} heroIdx @param {number} stride @param {LegalAction[]} legal */
function normalizeActionWeights(weights, heroIdx, stride, legal) {
  let sum = 0;
  for (let a = 0; a < legal.length; a += 1) {
    sum += atF32(weights, a * stride + heroIdx);
  }
  if (!(sum > 0)) return undefined;
  const out = new Float32Array(NUM_ACTIONS);
  for (let a = 0; a < legal.length; a += 1) {
    out[at(legal, a).actionId] = atF32(weights, a * stride + heroIdx) / sum;
  }
  return out;
}

/** @param {DecisionNode} root @param {DecisionNode} target @param {RiverReaches} reaches @param {SubgameCombos} combos @param {LegalAction[]} legal @param {DcfrOptions} opts @returns {SolvedDecision | undefined} */
export function solveSubgameDcfrPolicy(
  root,
  target,
  reaches,
  combos,
  legal,
  opts,
) {
  runSubgameDcfr(root, reaches, combos.count, opts);
  const villainMass = findTargetVillainMass(root, target, combos, reaches, 0);
  if (!(villainMass > MIN_VILLAIN_MASS)) return undefined;
  const probs =
    normalizeActionWeights(
      target.stratSum,
      combos.heroIdx,
      combos.count,
      legal,
    ) ??
    normalizeActionWeights(target.regrets, combos.heroIdx, combos.count, legal);
  if (!probs) return undefined;
  const handPlay = Float32Array.from(target.stratSum, (_, i) =>
    observedActionProb(
      { node: target, matchIdx: Math.floor(i / combos.count) },
      combos.count,
      i % combos.count,
    ),
  );
  return { probs, legal, handPlay };
}
