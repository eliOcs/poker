import {
  RIVER_COMBOS,
  buildRiverCombos,
  estimateRiverEntryRanges,
} from "./river-ranges.js";
import { evalRiverTerminal } from "./river-terminals.js";
import {
  RIVER_PLAYERS_HU,
  RIVER_PLAYERS_MW,
  buildRiverSubgameTree,
  identifyRiverSubgame,
} from "./river-tree.js";
import { NUM_ACTIONS } from "./state.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-ranges.js").RiverCombos} RiverCombos
 * @typedef {import("./river-tree.js").DecisionNode} DecisionNode
 * @typedef {import("./river-tree.js").RiverNode} RiverNode
 * @typedef {import("./river-tree.js").RiverPlayer} RiverPlayer
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 */

const DCFR_ITERS_HU = 16;
const DCFR_WARMUP_HU = 4;
const DCFR_ITERS_MW = 12;
const DCFR_WARMUP_MW = 3;
const MAX_CFR_DEPTH = 24;
const MAX_NODE_ACTIONS = 8;
const PIKL_ETA_CHECK = 6.0;
const PIKL_EPS_CHECK = 0.005;
const PIKL_ETA_BET = 13.0;
const PIKL_EPS_BET = 0.025;
const MIN_CLAMPED_DQ = -3.0;
const MIN_VILLAIN_MASS = 1e-12;

const REACH_BUFS = Array.from(
  { length: MAX_CFR_DEPTH },
  () => new Float32Array(RIVER_COMBOS),
);
const EV_BUFS = Array.from(
  { length: MAX_CFR_DEPTH },
  () => new Float32Array(RIVER_COMBOS),
);
const STRAT_BUFS = Array.from(
  { length: MAX_CFR_DEPTH },
  () => new Float32Array(MAX_NODE_ACTIONS * RIVER_COMBOS),
);
const CHILD_EV_BUFS = Array.from({ length: MAX_CFR_DEPTH }, () =>
  Array.from(
    { length: MAX_NODE_ACTIONS },
    () => new Float32Array(RIVER_COMBOS),
  ),
);
const REGRET_SUM = new Float32Array(RIVER_COMBOS);
const ROOT_EV = new Float32Array(RIVER_COMBOS);

/** @param {Float32Array} a @param {number} i */
function f32(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`Float32Array index ${i}`);
  return v;
}

/** @param {readonly CardId[]} a @param {number} i @returns {CardId} */
function cardAt(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`CardId array index ${i}`);
  return v;
}

/** @param {Float64Array} a @param {number} i */
function f64(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`Float64Array index ${i}`);
  return v;
}

/**
 * @template T
 * @param {readonly T[]} arr
 * @param {number} idx
 * @returns {T}
 */
function itemAt(arr, idx) {
  const val = arr[idx];
  if (val === undefined) {
    throw new RangeError(`Array index ${idx} out of bounds`);
  }
  return val;
}

/**
 * @param {Float32Array} dst
 * @param {Float32Array} reach
 * @param {Float32Array} strat
 * @param {number} base
 */
function scaleReach(dst, reach, strat, base) {
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    dst[i] = f32(reach, i) * f32(strat, base + i);
  }
}

/**
 * @param {Float32Array} dst
 * @param {Float32Array} src
 */
function addInPlace(dst, src) {
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    dst[i] = f32(dst, i) + f32(src, i);
  }
}

/**
 * @param {Float32Array} dst
 * @param {Float32Array} strat
 * @param {number} base
 * @param {Float32Array} childEv
 */
function addWeightedEv(dst, strat, base, childEv) {
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    dst[i] = f32(dst, i) + f32(strat, base + i) * f32(childEv, i);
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
    const base = a * RIVER_COMBOS;
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      const r = f32(values, base + i);
      if (r > 0) REGRET_SUM[i] = f32(REGRET_SUM, i) + r;
    }
  }
  const uniform = 1 / numActions;
  for (let a = 0; a < numActions; a += 1) {
    const base = a * RIVER_COMBOS;
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      const sum = f32(REGRET_SUM, i);
      const r = f32(values, base + i);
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
    addWeightedEv(outEv, strat, a * RIVER_COMBOS, itemAt(childEvs, a));
  }

  const reg = node.regrets;
  for (let a = 0; a < numActions; a += 1) {
    const base = a * RIVER_COMBOS;
    const ce = itemAt(childEvs, a);
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      const next = f32(reg, base + i) * posDisc + (f32(ce, i) - f32(outEv, i));
      reg[base + i] = next > 0 ? next : 0;
    }
  }

  if (stratW <= 0) return;
  const ss = node.stratSum;
  for (let a = 0; a < numActions; a += 1) {
    const base = a * RIVER_COMBOS;
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      ss[base + i] =
        f32(ss, base + i) + stratW * f32(myReach, i) * f32(strat, base + i);
    }
  }
}

/**
 * @typedef {[Float32Array, Float32Array] | [Float32Array, Float32Array, Float32Array]} RiverReaches
 * @typedef {{ reaches: RiverReaches, traverser: RiverPlayer, posDisc: number, stratW: number, combos: RiverCombos }} TraverseCtx
 */

/** @param {RiverReaches} reaches @param {RiverPlayer} player */
function reachAt(reaches, player) {
  if (reaches.length === 3) return reaches[player];
  if (player === 2) throw new RangeError("Player 2 out of bounds for 2-way");
  return reaches[player];
}

/** @param {RiverReaches} reaches @param {RiverPlayer} player @param {Float32Array} nextReach */
function setReach(reaches, player, nextReach) {
  if (reaches.length === 3) {
    const prev = reaches[player];
    reaches[player] = nextReach;
    return prev;
  }
  if (player === 2) throw new RangeError("Player 2 out of bounds for 2-way");
  const prev = reaches[player];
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
  const nextR = itemAt(REACH_BUFS, depth);
  const childEv = itemAt(EV_BUFS, depth);
  const oppR = reachAt(reaches, node.player);
  for (let a = 0; a < node.children.length; a += 1) {
    scaleReach(nextR, oppR, strat, a * RIVER_COMBOS);
    withReplacedReach(reaches, node.player, nextR, () => {
      visit(itemAt(node.children, a), childEv);
    });
    if (a === 0) outEv.set(childEv);
    else addInPlace(outEv, childEv);
  }
}

/** @param {RiverNode} node @param {RiverReaches} reaches @param {RiverPlayer} player @param {RiverCombos} combos @param {Float32Array} outEv @param {(decision: DecisionNode) => void} onDecision */
function dispatchRiverNode(node, reaches, player, combos, outEv, onDecision) {
  if (node.kind !== "decision") {
    evalRiverTerminal(outEv, node, reaches, player, combos);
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
    ctx.combos,
    outEv,
    (decision) => {
      const strat = itemAt(STRAT_BUFS, depth);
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
      const nextR = itemAt(REACH_BUFS, depth);
      const childEvs = itemAt(CHILD_EV_BUFS, depth);
      const myR = reachAt(ctx.reaches, ctx.traverser);
      for (let a = 0; a < decision.children.length; a += 1) {
        scaleReach(nextR, myR, strat, a * RIVER_COMBOS);
        withReplacedReach(ctx.reaches, ctx.traverser, nextR, () => {
          dcfrTraverse(
            itemAt(decision.children, a),
            ctx,
            depth + 1,
            itemAt(childEvs, a),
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

/**
 * @param {RiverCombos} combos
 * @param {Float32Array} oppReach
 */
function sumDisjointOppMass(combos, oppReach) {
  const heroIdx = combos.heroIdx;
  const hc0 = cardAt(combos.c0, heroIdx);
  const hc1 = cardAt(combos.c1, heroIdx);
  let mass = 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const a = cardAt(combos.c0, i);
    const b = cardAt(combos.c1, i);
    if (a === hc0 || a === hc1 || b === hc0 || b === hc1) continue;
    mass += f32(oppReach, i);
  }
  return mass;
}

/** @param {RiverCombos} combos @param {RiverReaches} reaches @param {RiverPlayer} hero */
function sumOpponentProductMass(combos, reaches, hero) {
  if (reaches.length === 2) {
    return sumDisjointOppMass(combos, reaches[hero === 0 ? 1 : 0]);
  }
  const rU = reaches[hero === 0 ? 1 : 0];
  const rV = reaches[hero === 2 ? 1 : 2];
  return sumDisjointOppMass(combos, rU) * sumDisjointOppMass(combos, rV);
}

/** @param {DecisionNode} root @param {DecisionNode} target @param {RiverCombos} combos @param {RiverReaches} initReaches @returns {{ heroActionEv: Float64Array, villainMass: number }} */
function evaluateHeroActionValues(root, target, combos, initReaches) {
  const heroPlayer = target.player;
  const heroIdx = combos.heroIdx;
  const heroActionEv = new Float64Array(target.children.length);
  let villainMass = 0;

  /** @param {DecisionNode} node @param {RiverReaches} reaches @param {Float32Array} strat @param {number} depth @param {Float32Array} outEv */
  function visitHeroActions(node, reaches, strat, depth, outEv) {
    const nextR = itemAt(REACH_BUFS, depth);
    const childEv = itemAt(EV_BUFS, depth);
    const myR = reachAt(reaches, heroPlayer);
    if (node === target) {
      villainMass = sumOpponentProductMass(combos, reaches, heroPlayer);
    }
    outEv.fill(0);
    for (let a = 0; a < node.children.length; a += 1) {
      const base = a * RIVER_COMBOS;
      scaleReach(nextR, myR, strat, base);
      withReplacedReach(reaches, heroPlayer, nextR, () => {
        traverseAvg(itemAt(node.children, a), reaches, depth + 1, childEv);
      });
      if (node === target && villainMass > MIN_VILLAIN_MASS) {
        heroActionEv[a] = f32(childEv, heroIdx) / villainMass;
      }
      addWeightedEv(outEv, strat, base, childEv);
    }
  }

  /** @param {RiverNode} node @param {RiverReaches} reaches @param {number} depth @param {Float32Array} outEv */
  function traverseAvg(node, reaches, depth, outEv) {
    dispatchRiverNode(node, reaches, heroPlayer, combos, outEv, (decision) => {
      const strat = itemAt(STRAT_BUFS, depth);
      regretMatchInto(decision.stratSum, decision.children.length, strat);
      if (decision.player !== heroPlayer) {
        sumOpponentChildren(
          decision,
          reaches,
          strat,
          depth,
          outEv,
          (c, out) => {
            traverseAvg(c, reaches, depth + 1, out);
          },
        );
        return;
      }
      visitHeroActions(decision, reaches, strat, depth, outEv);
    });
  }

  traverseAvg(root, initReaches, 0, ROOT_EV);
  return { heroActionEv, villainMass };
}

/**
 * @param {LegalAction[]} legal
 * @param {Float32Array} blueprintProbs
 * @param {Float64Array} heroActionEv
 * @param {number} potScale
 * @param {boolean} facingBet
 * @returns {Float32Array}
 */
function applyPiklRegularization(
  legal,
  blueprintProbs,
  heroActionEv,
  potScale,
  facingBet,
) {
  let maxQ = -Infinity;
  for (let i = 0; i < legal.length; i += 1) {
    const q = f64(heroActionEv, i);
    if (q > maxQ) maxQ = q;
  }

  const eta = facingBet ? PIKL_ETA_BET : PIKL_ETA_CHECK;
  const eps = facingBet ? PIKL_EPS_BET : PIKL_EPS_CHECK;
  const refined = new Float32Array(NUM_ACTIONS);
  let sum = 0;

  for (let i = 0; i < legal.length; i += 1) {
    const act = itemAt(legal, i);
    const dq = Math.max(
      MIN_CLAMPED_DQ,
      (f64(heroActionEv, i) - maxQ) / potScale,
    );
    const w = (f32(blueprintProbs, act.actionId) + eps) * Math.exp(eta * dq);
    refined[act.actionId] = w;
    sum += w;
  }
  if (sum <= 0) {
    throw new Error("piKL refinement produced zero probability mass");
  }
  for (const act of legal) {
    refined[act.actionId] = f32(refined, act.actionId) / sum;
  }
  return refined;
}

/**
 * @param {NLHEState} state
 * @param {LegalAction[]} legal
 * @param {Float32Array} blueprintProbs
 * @returns {Float32Array | undefined}
 */
export function refineRiverProbs(state, legal, blueprintProbs) {
  if (legal.length <= 1) return undefined;
  const info = identifyRiverSubgame(state);
  if (!info) return undefined;

  const actingSeat = info.actingSeat;
  const combos = buildRiverCombos(state.board, state.hole[actingSeat]);
  const reaches = estimateRiverEntryRanges(state, combos, info.seats);
  const { root, targetNode } = buildRiverSubgameTree(state, info, legal);

  const isThreeWay = info.seats.length === 3;
  const iters = isThreeWay ? DCFR_ITERS_MW : DCFR_ITERS_HU;
  const warmup = isThreeWay ? DCFR_WARMUP_MW : DCFR_WARMUP_HU;
  const players = isThreeWay ? RIVER_PLAYERS_MW : RIVER_PLAYERS_HU;
  for (let t = 1; t <= iters; t += 1) {
    const t15 = Math.pow(t, 1.5);
    const posDisc = t15 / (t15 + 1);
    const stratW = t > warmup ? t * t * t : 0;
    for (const traverser of players) {
      dcfrTraverse(
        root,
        { reaches, traverser, posDisc, stratW, combos },
        0,
        ROOT_EV,
      );
    }
  }

  const { heroActionEv, villainMass } = evaluateHeroActionValues(
    root,
    targetNode,
    combos,
    reaches,
  );
  if (villainMass <= MIN_VILLAIN_MASS) return undefined;

  const potScale = Math.max(1, state.pot / info.pot0);
  const facingBet = state.currentBet > state.streetBets[actingSeat];
  return applyPiklRegularization(
    legal,
    blueprintProbs,
    heroActionEv,
    potScale,
    facingBet,
  );
}
