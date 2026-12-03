import { RIVER_COMBOS, TURN_COMBOS } from "./river-ranges.js";
import { evalTwoWayFold, evalTwoWayShowdown } from "./river-terminals.js";

/**
 * @typedef {import("./river-ranges.js").BoardCombos} BoardCombos
 * @typedef {import("./river-search.js").LeafEvalCtx} LeafEvalCtx
 * @typedef {import("./river-terminals.js").TwoReaches} TwoReaches
 * @typedef {{ reg0: Float32Array, s0: Float32Array, reg1: Float32Array, s1: Float32Array, reg2: Float32Array, s2: Float32Array, reg3: Float32Array, s3: Float32Array }} MiniRiverNode
 * @typedef {{ cMin: number, bet: number, nodes: MiniRiverNode[] }} MiniRiverState
 * @typedef {{ weight: number, combos: BoardCombos, turnIdx: Int32Array }} MiniRunout
 * @typedef {{ runouts: readonly MiniRunout[], comboWeightDenom: Float32Array }} MiniRunoutBundle
 */

const MINI_RIVER_BET_FRAC = 0.75;
const R0 = new Float32Array(RIVER_COMBOS);
const R1 = new Float32Array(RIVER_COMBOS);
const TMP_EV = new Float32Array(RIVER_COMBOS);
const S0 = new Float32Array(2 * RIVER_COMBOS);
const S1 = new Float32Array(2 * RIVER_COMBOS);
const S2 = new Float32Array(2 * RIVER_COMBOS);
const S3 = new Float32Array(2 * RIVER_COMBOS);
const RA = new Float32Array(RIVER_COMBOS);
const RB = new Float32Array(RIVER_COMBOS);
const EVA = new Float32Array(RIVER_COMBOS);
const EVB = new Float32Array(RIVER_COMBOS);
const EVC = new Float32Array(RIVER_COMBOS);
const EVD = new Float32Array(RIVER_COMBOS);

/** @param {Float32Array | Int32Array} a @param {number} i */
function numAt(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`TypedArray index ${i}`);
  return v;
}

/** @template T @param {readonly T[]} a @param {number} i @returns {T} */
function itemAt(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`Array index ${i}`);
  return v;
}

/** @param {number} numRunouts @param {number} cMin @param {number} effRemRatio @returns {MiniRiverState} */
export function createMiniRiverState(numRunouts, cMin, effRemRatio) {
  if (numRunouts <= 0 || effRemRatio <= 0) {
    throw new Error(
      "Mini-river state requires positive runouts and effective remaining stack",
    );
  }
  const bet = Math.min(effRemRatio, MINI_RIVER_BET_FRAC * (1 + 2 * cMin));
  const nodes = Array.from({ length: numRunouts }, () => ({
    reg0: new Float32Array(2 * RIVER_COMBOS),
    s0: new Float32Array(2 * RIVER_COMBOS),
    reg1: new Float32Array(2 * RIVER_COMBOS),
    s1: new Float32Array(2 * RIVER_COMBOS),
    reg2: new Float32Array(2 * RIVER_COMBOS),
    s2: new Float32Array(2 * RIVER_COMBOS),
    reg3: new Float32Array(2 * RIVER_COMBOS),
    s3: new Float32Array(2 * RIVER_COMBOS),
  }));
  return { cMin, bet, nodes };
}

/** @param {Float32Array} buf @param {Float32Array} out */
function regretMatchBinary(buf, out) {
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const r0 = Math.max(0, numAt(buf, i));
    const r1 = Math.max(0, numAt(buf, RIVER_COMBOS + i));
    const s = r0 + r1;
    out[i] = s > 0 ? r0 / s : 0.5;
    out[RIVER_COMBOS + i] = s > 0 ? r1 / s : 0.5;
  }
}

/** @param {Float32Array} b0 @param {Float32Array} b1 @param {Float32Array} b2 @param {Float32Array} b3 */
function loadMiniRiverStrategiesFrom(b0, b1, b2, b3) {
  regretMatchBinary(b0, S0);
  regretMatchBinary(b1, S1);
  regretMatchBinary(b2, S2);
  regretMatchBinary(b3, S3);
}

/** @typedef {(reg: Float32Array, ss: Float32Array, strat: Float32Array, ev0: Float32Array, ev1: Float32Array, reach: Float32Array, reachScale: Float32Array | undefined, out: Float32Array) => void} MixBinaryFn */
/** @typedef {{ loadStrategies: (mr: MiniRiverNode) => void, mixNode: MixBinaryFn }} MiniRiverEvaluator */

/** @param {Float32Array} strat @param {Float32Array} ev0 @param {Float32Array} ev1 @param {Float32Array} out */
function mixBinaryAvg(strat, ev0, ev1, out) {
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    out[i] =
      numAt(out, i) +
      numAt(strat, i) * numAt(ev0, i) +
      numAt(strat, RIVER_COMBOS + i) * numAt(ev1, i);
  }
}

/** @param {number} posDisc @param {number} stratW @returns {MixBinaryFn} */
function createDcfrMixer(posDisc, stratW) {
  return (reg, ss, strat, ev0, ev1, reach, reachScale, out) => {
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      const p0 = numAt(strat, i);
      const p1 = numAt(strat, RIVER_COMBOS + i);
      const v0 = numAt(ev0, i);
      const v1 = numAt(ev1, i);
      const val = p0 * v0 + p1 * v1;
      out[i] = numAt(out, i) + val;
      const n0 = numAt(reg, i) * posDisc + (v0 - val);
      const n1 = numAt(reg, RIVER_COMBOS + i) * posDisc + (v1 - val);
      reg[i] = n0 > 0 ? n0 : 0;
      reg[RIVER_COMBOS + i] = n1 > 0 ? n1 : 0;
      if (stratW > 0) {
        const w =
          stratW * numAt(reach, i) * (reachScale ? numAt(reachScale, i) : 1);
        ss[i] = numAt(ss, i) + w * p0;
        ss[RIVER_COMBOS + i] = numAt(ss, RIVER_COMBOS + i) + w * p1;
      }
    }
  };
}

/** @param {LeafEvalCtx} ctx @returns {MiniRiverEvaluator} */
function createMiniRiverEvaluator(ctx) {
  if (ctx.mode === "avg") {
    return {
      loadStrategies: (mr) => {
        loadMiniRiverStrategiesFrom(mr.s0, mr.s1, mr.s2, mr.s3);
      },
      mixNode: (_reg, _ss, strat, ev0, ev1, _reach, _scale, out) => {
        mixBinaryAvg(strat, ev0, ev1, out);
      },
    };
  }
  return {
    loadStrategies: (mr) => {
      loadMiniRiverStrategiesFrom(mr.reg0, mr.reg1, mr.reg2, mr.reg3);
    },
    mixNode: createDcfrMixer(ctx.posDisc, ctx.stratW),
  };
}

/** @param {BoardCombos} combos @param {MiniRiverNode} mr @param {number} cMin @param {number} bet @param {MixBinaryFn} mixNode */
function traverseMiniRiverOop(combos, mr, cMin, bet, mixNode) {
  const halfBase = 0.5 + cMin;
  const halfCall = halfBase + bet;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    RA[i] = numAt(R1, i) * numAt(S1, i);
    RB[i] = numAt(R1, i) * numAt(S1, RIVER_COMBOS + i);
  }
  evalTwoWayFold(EVA, RA, 1 + cMin, combos);
  evalTwoWayShowdown(EVB, RB, halfCall, combos);
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    EVB[i] = numAt(EVB, i) + numAt(EVA, i);
  }

  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    RA[i] = numAt(R1, i) * numAt(S2, i);
    RB[i] = numAt(R1, i) * numAt(S2, RIVER_COMBOS + i);
  }
  evalTwoWayShowdown(EVA, RA, halfBase, combos);
  evalTwoWayShowdown(EVD, RB, halfCall, combos, { val: -cMin, out: EVC });
  mixNode(mr.reg3, mr.s3, S3, EVC, EVD, R0, S0, EVA);
  mixNode(mr.reg0, mr.s0, S0, EVA, EVB, R0, undefined, TMP_EV);
}

/** @param {BoardCombos} combos @param {MiniRiverNode} mr @param {number} cMin @param {number} bet @param {MixBinaryFn} mixNode */
function traverseMiniRiverIp(combos, mr, cMin, bet, mixNode) {
  const halfBase = 0.5 + cMin;
  const halfCall = halfBase + bet;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    RA[i] = numAt(R0, i) * numAt(S0, RIVER_COMBOS + i);
  }
  evalTwoWayShowdown(EVB, RA, halfCall, combos, { val: -cMin, out: EVA });
  mixNode(mr.reg1, mr.s1, S1, EVA, EVB, R1, undefined, TMP_EV);

  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const chk = numAt(R0, i) * numAt(S0, i);
    RA[i] = chk;
    RB[i] = chk * numAt(S3, i);
  }
  evalTwoWayShowdown(EVA, RA, halfBase, combos);
  evalTwoWayFold(EVC, RB, 1 + cMin, combos);
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    RB[i] = numAt(RA, i) * numAt(S3, RIVER_COMBOS + i);
  }
  evalTwoWayShowdown(EVD, RB, halfCall, combos);
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    EVD[i] = numAt(EVD, i) + numAt(EVC, i);
  }
  mixNode(mr.reg2, mr.s2, S2, EVA, EVD, R1, undefined, TMP_EV);
}

/** @param {Float32Array} outEv @param {TwoReaches} reaches @param {MiniRiverState} mini @param {MiniRunoutBundle} bundle @param {0 | 1} traverser @param {LeafEvalCtx} ctx */
export function evalMiniRiverAcrossRunouts(
  outEv,
  reaches,
  mini,
  bundle,
  traverser,
  ctx,
) {
  if (mini.nodes.length !== bundle.runouts.length) {
    throw new Error("Mini-river node count does not match river runouts");
  }
  outEv.fill(0, 0, TURN_COMBOS);
  const { loadStrategies, mixNode } = createMiniRiverEvaluator(ctx);
  for (let k = 0; k < bundle.runouts.length; k += 1) {
    const ro = itemAt(bundle.runouts, k);
    const mr = itemAt(mini.nodes, k);
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      const ti = numAt(ro.turnIdx, i);
      R0[i] = numAt(reaches[0], ti);
      R1[i] = numAt(reaches[1], ti);
    }
    loadStrategies(mr);
    TMP_EV.fill(0);
    if (traverser === 0) {
      traverseMiniRiverOop(ro.combos, mr, mini.cMin, mini.bet, mixNode);
    } else {
      traverseMiniRiverIp(ro.combos, mr, mini.cMin, mini.bet, mixNode);
    }
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      const ti = numAt(ro.turnIdx, i);
      outEv[ti] = numAt(outEv, ti) + ro.weight * numAt(TMP_EV, i);
    }
  }
  for (let i = 0; i < TURN_COMBOS; i += 1) {
    outEv[i] = numAt(outEv, i) * numAt(bundle.comboWeightDenom, i);
  }
}
