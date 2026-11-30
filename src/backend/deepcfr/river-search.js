import {
  NUM_CARDS,
  RIVER_COMBOS,
  buildRiverCombos,
  estimateRiverEntryRanges,
} from "./river-ranges.js";
import { buildRiverSubgameTree, identifyHeadsUpRiver } from "./river-tree.js";
import { NUM_ACTIONS } from "./state.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-ranges.js").RiverCombos} RiverCombos
 * @typedef {import("./river-tree.js").DecisionNode} DecisionNode
 * @typedef {import("./river-tree.js").FoldNode} FoldNode
 * @typedef {import("./river-tree.js").RiverNode} RiverNode
 * @typedef {import("./river-tree.js").RiverPlayer} RiverPlayer
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 */

const DCFR_ITERS = 16;
const DCFR_WARMUP = 4;
const MAX_CFR_DEPTH = 12;
const MAX_NODE_ACTIONS = 8;
const PIKL_ETA_CHECK = 6.0;
const PIKL_EPS_CHECK = 0.005;
const PIKL_ETA_BET = 13.0;
const PIKL_EPS_BET = 0.025;
const MIN_CLAMPED_DQ = -3.0;
const MIN_VILLAIN_MASS = 1e-12;

const CARD_A = new Float32Array(NUM_CARDS);
const CARD_B = new Float32Array(NUM_CARDS);
const WIN_MASS = new Float32Array(RIVER_COMBOS);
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

/** @param {Int32Array} a @param {number} i */
function i32(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`Int32Array index ${i}`);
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
 * @param {Float32Array} cardSum
 * @param {Float32Array} oppReach
 * @param {readonly CardId[]} c0
 * @param {readonly CardId[]} c1
 * @param {number} start
 * @param {number} end
 * @returns {number}
 */
function accumulateGroupMass(cardSum, oppReach, c0, c1, start, end) {
  let added = 0;
  for (let i = start; i < end; i += 1) {
    const r = f32(oppReach, i);
    if (r === 0) continue;
    added += r;
    const a = cardAt(c0, i);
    const b = cardAt(c1, i);
    cardSum[a] = f32(cardSum, a) + r;
    cardSum[b] = f32(cardSum, b) + r;
  }
  return added;
}

/**
 * @param {Float32Array} outEv
 * @param {Float32Array} oppReach
 * @param {RiverCombos} combos
 * @param {FoldNode} node
 * @param {RiverPlayer} traverser
 */
function evalFoldTerminal(outEv, oppReach, combos, node, traverser) {
  const c0 = combos.c0;
  const c1 = combos.c1;
  const val =
    node.winner === traverser
      ? 1 + (traverser === 0 ? node.ipContrib : node.oopContrib)
      : -(traverser === 0 ? node.oopContrib : node.ipContrib);

  CARD_A.fill(0);
  const totalOpp = accumulateGroupMass(
    CARD_A,
    oppReach,
    c0,
    c1,
    0,
    RIVER_COMBOS,
  );
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const a = cardAt(c0, i);
    const b = cardAt(c1, i);
    const valid = totalOpp - f32(CARD_A, a) - f32(CARD_A, b) + f32(oppReach, i);
    outEv[i] = val * valid;
  }
}

/**
 * @param {Float32Array} oppReach
 * @param {RiverCombos} combos
 * @returns {number}
 */
function computeAscendingWinMass(oppReach, combos) {
  const c0 = combos.c0;
  const c1 = combos.c1;
  const gStarts = combos.groupStarts;
  const gEnds = combos.groupEnds;
  CARD_A.fill(0);
  let prefixSum = 0;
  for (let g = 0; g < combos.numGroups; g += 1) {
    const start = i32(gStarts, g);
    const end = i32(gEnds, g);
    for (let i = start; i < end; i += 1) {
      WIN_MASS[i] =
        prefixSum - f32(CARD_A, cardAt(c0, i)) - f32(CARD_A, cardAt(c1, i));
    }
    prefixSum += accumulateGroupMass(CARD_A, oppReach, c0, c1, start, end);
  }
  return prefixSum;
}

/**
 * @param {Float32Array} outEv
 * @param {Float32Array} oppReach
 * @param {RiverCombos} combos
 * @param {number} contrib
 */
function evalShowdownTerminal(outEv, oppReach, combos, contrib) {
  const totalOpp = computeAscendingWinMass(oppReach, combos);
  const c0 = combos.c0;
  const c1 = combos.c1;
  const gStarts = combos.groupStarts;
  const gEnds = combos.groupEnds;
  const halfTotal = 0.5 + contrib;

  CARD_B.fill(0);
  let suffixSum = 0;
  for (let g = combos.numGroups - 1; g >= 0; g -= 1) {
    const start = i32(gStarts, g);
    const end = i32(gEnds, g);
    for (let i = start; i < end; i += 1) {
      const a = cardAt(c0, i);
      const b = cardAt(c1, i);
      const loseMass = suffixSum - f32(CARD_B, a) - f32(CARD_B, b);
      const validOpp =
        totalOpp - f32(CARD_A, a) - f32(CARD_A, b) + f32(oppReach, i);
      outEv[i] = 0.5 * validOpp + halfTotal * (f32(WIN_MASS, i) - loseMass);
    }
    suffixSum += accumulateGroupMass(CARD_B, oppReach, c0, c1, start, end);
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
 * @param {DecisionNode} node
 * @param {Float32Array} r0
 * @param {Float32Array} r1
 * @param {Float32Array} strat
 * @param {number} depth
 * @param {Float32Array} outEv
 * @param {(child: RiverNode, nextR0: Float32Array, nextR1: Float32Array, childOut: Float32Array) => void} visit
 */
function sumOpponentChildren(node, r0, r1, strat, depth, outEv, visit) {
  const nextR = itemAt(REACH_BUFS, depth);
  const childEv = itemAt(EV_BUFS, depth);
  const oppR = node.player === 0 ? r0 : r1;
  for (let a = 0; a < node.children.length; a += 1) {
    scaleReach(nextR, oppR, strat, a * RIVER_COMBOS);
    visit(
      itemAt(node.children, a),
      node.player === 0 ? nextR : r0,
      node.player === 1 ? nextR : r1,
      childEv,
    );
    if (a === 0) outEv.set(childEv);
    else addInPlace(outEv, childEv);
  }
}

/**
 * @param {DecisionNode} node
 * @param {Float32Array} r0
 * @param {Float32Array} r1
 * @param {RiverPlayer} traverser
 * @param {number} posDisc
 * @param {number} stratW
 * @param {number} depth
 * @param {Float32Array} outEv
 * @param {RiverCombos} combos
 */
function dcfrTraverseDecision(
  node,
  r0,
  r1,
  traverser,
  posDisc,
  stratW,
  depth,
  outEv,
  combos,
) {
  const strat = itemAt(STRAT_BUFS, depth);
  regretMatchInto(node.regrets, node.children.length, strat);

  if (node.player !== traverser) {
    sumOpponentChildren(node, r0, r1, strat, depth, outEv, (c, n0, n1, out) => {
      dcfrTraverse(
        c,
        n0,
        n1,
        traverser,
        posDisc,
        stratW,
        depth + 1,
        out,
        combos,
      );
    });
    return;
  }

  const nextR = itemAt(REACH_BUFS, depth);
  const childEvs = itemAt(CHILD_EV_BUFS, depth);
  const myR = traverser === 0 ? r0 : r1;
  for (let a = 0; a < node.children.length; a += 1) {
    scaleReach(nextR, myR, strat, a * RIVER_COMBOS);
    dcfrTraverse(
      itemAt(node.children, a),
      traverser === 0 ? nextR : r0,
      traverser === 1 ? nextR : r1,
      traverser,
      posDisc,
      stratW,
      depth + 1,
      itemAt(childEvs, a),
      combos,
    );
  }
  updateTraverserRegrets(node, myR, strat, childEvs, posDisc, stratW, outEv);
}

/**
 * @param {RiverNode} node
 * @param {Float32Array} r0
 * @param {Float32Array} r1
 * @param {RiverPlayer} player
 * @param {RiverCombos} combos
 * @param {Float32Array} outEv
 * @param {(decision: DecisionNode) => void} onDecision
 */
function dispatchRiverNode(node, r0, r1, player, combos, outEv, onDecision) {
  switch (node.kind) {
    case "fold":
      evalFoldTerminal(outEv, player === 0 ? r1 : r0, combos, node, player);
      return;
    case "showdown":
      evalShowdownTerminal(outEv, player === 0 ? r1 : r0, combos, node.contrib);
      return;
    case "decision":
      onDecision(node);
      return;
    default:
      throw new Error("Unexpected river subgame node kind");
  }
}

/**
 * @param {RiverNode} node
 * @param {Float32Array} r0
 * @param {Float32Array} r1
 * @param {RiverPlayer} traverser
 * @param {number} posDisc
 * @param {number} stratW
 * @param {number} depth
 * @param {Float32Array} outEv
 * @param {RiverCombos} combos
 */
function dcfrTraverse(
  node,
  r0,
  r1,
  traverser,
  posDisc,
  stratW,
  depth,
  outEv,
  combos,
) {
  dispatchRiverNode(node, r0, r1, traverser, combos, outEv, (decision) => {
    dcfrTraverseDecision(
      decision,
      r0,
      r1,
      traverser,
      posDisc,
      stratW,
      depth,
      outEv,
      combos,
    );
  });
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

/**
 * @param {DecisionNode} root
 * @param {DecisionNode} target
 * @param {RiverCombos} combos
 * @param {Float32Array} initReach0
 * @param {Float32Array} initReach1
 * @returns {{ heroActionEv: Float64Array, villainMass: number }}
 */
function evaluateHeroActionValues(
  root,
  target,
  combos,
  initReach0,
  initReach1,
) {
  const heroPlayer = target.player;
  const heroIdx = combos.heroIdx;
  const heroActionEv = new Float64Array(target.children.length);
  let villainMass = 0;

  /**
   * @param {DecisionNode} node
   * @param {Float32Array} r0
   * @param {Float32Array} r1
   * @param {Float32Array} strat
   * @param {number} depth
   * @param {Float32Array} outEv
   */
  function visitHeroActions(node, r0, r1, strat, depth, outEv) {
    const nextR = itemAt(REACH_BUFS, depth);
    const childEv = itemAt(EV_BUFS, depth);
    const myR = heroPlayer === 0 ? r0 : r1;
    if (node === target) {
      villainMass = sumDisjointOppMass(combos, heroPlayer === 0 ? r1 : r0);
    }
    outEv.fill(0);
    for (let a = 0; a < node.children.length; a += 1) {
      const base = a * RIVER_COMBOS;
      scaleReach(nextR, myR, strat, base);
      traverseAvg(
        itemAt(node.children, a),
        heroPlayer === 0 ? nextR : r0,
        heroPlayer === 1 ? nextR : r1,
        depth + 1,
        childEv,
      );
      if (node === target && villainMass > MIN_VILLAIN_MASS) {
        heroActionEv[a] = f32(childEv, heroIdx) / villainMass;
      }
      addWeightedEv(outEv, strat, base, childEv);
    }
  }

  /**
   * @param {RiverNode} node
   * @param {Float32Array} r0
   * @param {Float32Array} r1
   * @param {number} depth
   * @param {Float32Array} outEv
   */
  function traverseAvg(node, r0, r1, depth, outEv) {
    dispatchRiverNode(node, r0, r1, heroPlayer, combos, outEv, (decision) => {
      const strat = itemAt(STRAT_BUFS, depth);
      regretMatchInto(decision.stratSum, decision.children.length, strat);
      if (decision.player !== heroPlayer) {
        sumOpponentChildren(
          decision,
          r0,
          r1,
          strat,
          depth,
          outEv,
          (c, n0, n1, out) => {
            traverseAvg(c, n0, n1, depth + 1, out);
          },
        );
        return;
      }
      visitHeroActions(decision, r0, r1, strat, depth, outEv);
    });
  }

  traverseAvg(root, initReach0, initReach1, 0, ROOT_EV);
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
  const hu = identifyHeadsUpRiver(state);
  if (!hu) return undefined;

  const actingSeat = hu.actingSeat;
  const combos = buildRiverCombos(state.board, state.hole[actingSeat]);
  const [r0, r1] = estimateRiverEntryRanges(
    state,
    combos,
    hu.oopSeat,
    hu.ipSeat,
  );
  const { root, targetNode } = buildRiverSubgameTree(
    state,
    hu.pot0,
    hu.oopStack0,
    hu.ipStack0,
    legal,
  );

  for (let t = 1; t <= DCFR_ITERS; t += 1) {
    const t15 = Math.pow(t, 1.5);
    const posDisc = t15 / (t15 + 1);
    const stratW = t > DCFR_WARMUP ? t * t * t : 0;
    dcfrTraverse(root, r0, r1, 0, posDisc, stratW, 0, ROOT_EV, combos);
    dcfrTraverse(root, r0, r1, 1, posDisc, stratW, 0, ROOT_EV, combos);
  }

  const { heroActionEv, villainMass } = evaluateHeroActionValues(
    root,
    targetNode,
    combos,
    r0,
    r1,
  );
  if (villainMass <= MIN_VILLAIN_MASS) return undefined;

  const potScale = Math.max(1, state.pot / hu.pot0);
  const facingBet = state.currentBet > state.streetBets[actingSeat];
  return applyPiklRegularization(
    legal,
    blueprintProbs,
    heroActionEv,
    potScale,
    facingBet,
  );
}
