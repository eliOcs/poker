import { evalTwoWayFold } from "./river-terminals.js";
import { minRaiseToAmount, roundHalfEven, seatStack } from "./state.js";
import {
  TURN_CLUSTERS,
  evalTurnCfvLeaf,
  linearLayer,
  precomputeLeafCtx,
} from "./turn-cfv-net.js";
import { at, atF32, atU8 } from "./at.js";

/**
 * @typedef {import("../poker/types.js").Cents} Cents
 * @typedef {import("./river-terminals.js").TwoReaches} TwoReaches
 * @typedef {import("./river-tree.js").FlopSubgameInfo} FlopSubgameInfo
 * @typedef {import("./river-tree.js").TurnSubgameInfo} TurnSubgameInfo
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").RaiseActionId} RaiseActionId
 * @typedef {import("./turn-cfv-net.js").StreetComboPairs} StreetComboPairs
 * @typedef {import("./turn-cfv-net.js").TurnCfvNet} TurnCfvNet
 * @typedef {{ boardFeats: Float32Array, clusters: Uint8Array, comboEmb: Float32Array }} BoardInputs
 */

const RANGE_DIM = 2 * TURN_CLUSTERS;
const DEFENSE_TEMP = 0.08;
const COARSE_POINTS = 5;
const GOLDEN_STEPS = 4;
const PHI = (Math.sqrt(5) - 1) / 2;
const MIN_BET_FRAC = 0.2;
const MAX_BET_FRAC = 2.5;
const NEAR_ALL_IN_FRAC = 0.85;
/** @type {RaiseActionId} */
const FLOP_FREE_SLOT = 3;
/** @type {RaiseActionId} */
const TURN_FREE_SLOT = 2;

const CS_M_BOTH = new Float32Array(RANGE_DIM);
const CS_RAW_OUT = new Float32Array(RANGE_DIM);
const CS_M0 = new Float32Array(TURN_CLUSTERS);
const CS_M1 = new Float32Array(TURN_CLUSTERS);
const CS_M_VIL_CALL = new Float32Array(TURN_CLUSTERS);
const CS_V0 = new Float32Array(TURN_CLUSTERS);
const CS_V1 = new Float32Array(TURN_CLUSTERS);

/** @param {Float32Array} reach @param {Uint8Array} clusters @param {number} count @param {Float32Array} dst */
function aggregateClusterMass(reach, clusters, count, dst) {
  dst.fill(0);
  let tot = 0;
  for (let i = 0; i < count; i += 1) {
    const w = atF32(reach, i);
    if (w === 0) continue;
    const cl = atU8(clusters, i);
    dst[cl] = atF32(dst, cl) + w;
    tot += w;
  }
  if (!(tot > 0)) return false;
  const inv = 1 / tot;
  for (let k = 0; k < TURN_CLUSTERS; k += 1) dst[k] = atF32(dst, k) * inv;
  return true;
}

/** @param {Float32Array} m0 @param {Float32Array} m1 @param {Float32Array} ctxProj @param {TurnCfvNet} net */
function forwardZeroSumClusters(m0, m1, ctxProj, net) {
  CS_M_BOTH.set(m0, 0);
  CS_M_BOTH.set(m1, TURN_CLUSTERS);
  const h = net.hiddenDim;
  linearLayer(net.h0, net.rangeW, ctxProj, CS_M_BOTH, h, RANGE_DIM, true);
  linearLayer(net.hMid, net.fc2W, net.fc2B, net.h0, h, h, true);
  linearLayer(net.h1, net.fc3W, net.fc3B, net.hMid, h, h, true, net.h0);
  linearLayer(CS_RAW_OUT, net.headW, net.headB, net.h1, RANGE_DIM, h, false);
  let sum = 0;
  for (let k = 0; k < TURN_CLUSTERS; k += 1) {
    sum +=
      atF32(m0, k) * atF32(CS_RAW_OUT, k) +
      atF32(m1, k) * atF32(CS_RAW_OUT, TURN_CLUSTERS + k);
  }
  const delta = 0.5 * sum;
  for (let k = 0; k < TURN_CLUSTERS; k += 1) {
    CS_V0[k] = atF32(CS_RAW_OUT, k) - delta;
    CS_V1[k] = atF32(CS_RAW_OUT, TURN_CLUSTERS + k) - delta;
  }
}

/** @param {number} b @param {number} effSpr @param {0 | 1} heroPlayer @param {Float32Array} boardFeats @param {TurnCfvNet} net */
function scoreCandidateBet(b, effSpr, heroPlayer, boardFeats, net) {
  const scale = 1 + 2 * b;
  const ctxProj = precomputeLeafCtx(
    boardFeats,
    Math.max(effSpr - b, 0) / scale,
    net,
  );
  forwardZeroSumClusters(CS_M0, CS_M1, ctxProj, net);
  const vVil = heroPlayer === 0 ? CS_V1 : CS_V0;
  const mVil = heroPlayer === 0 ? CS_M1 : CS_M0;
  const mHero = heroPlayer === 0 ? CS_M0 : CS_M1;
  let callFrac = 0;
  for (let k = 0; k < TURN_CLUSTERS; k += 1) {
    const logit = (0.5 + scale * atF32(vVil, k)) / DEFENSE_TEMP;
    const pCall = 1 / (1 + Math.exp(-logit));
    const w = atF32(mVil, k) * pCall;
    CS_M_VIL_CALL[k] = w;
    callFrac += w;
  }
  const invCall = 1 / (callFrac + 1e-12);
  for (let k = 0; k < TURN_CLUSTERS; k += 1) {
    CS_M_VIL_CALL[k] = atF32(CS_M_VIL_CALL, k) * invCall;
  }
  if (heroPlayer === 0) {
    forwardZeroSumClusters(CS_M0, CS_M_VIL_CALL, ctxProj, net);
  } else {
    forwardZeroSumClusters(CS_M_VIL_CALL, CS_M1, ctxProj, net);
  }
  const vHero = heroPlayer === 0 ? CS_V0 : CS_V1;
  let ev = 0;
  for (let k = 0; k < TURN_CLUSTERS; k += 1) {
    ev +=
      atF32(mHero, k) *
      (1 - callFrac + callFrac * (0.5 + scale * atF32(vHero, k)));
  }
  return ev;
}

/** @param {TwoReaches} reaches @param {number} effSpr @param {0 | 1} heroPlayer @param {BoardInputs} board @param {StreetComboPairs} combos @param {TurnCfvNet} net */
function comboBetScorer(reaches, effSpr, heroPlayer, board, combos, net) {
  const { boardFeats, clusters, comboEmb } = board;
  const vilPlayer = heroPlayer === 0 ? 1 : 0;
  const [rHero, rVil] = [reaches[heroPlayer], reaches[vilPlayer]];
  const heroMass = new Float32Array(combos.count);
  // A fold worth one pot pays each combo the hero mass it can face.
  evalTwoWayFold(heroMass, rHero, 1, combos);
  const rCall = new Float32Array(combos.count);
  const ev = new Float32Array(combos.count);
  /** @type {TwoReaches} */
  const called = heroPlayer === 0 ? [rHero, rCall] : [rCall, rHero];
  return (/** @type {number} */ b) => {
    const leafSpr = Math.max(effSpr - b, 0) / (1 + 2 * b);
    const ctx = precomputeLeafCtx(boardFeats, leafSpr, net);
    /** @param {TwoReaches} r @param {0 | 1} p */
    const evalLeaf = (r, p) => {
      evalTurnCfvLeaf(ev, r, p, b, ctx, clusters, combos, net, comboEmb);
    };
    evalLeaf(reaches, vilPlayer);
    let total = 0;
    for (let i = 0; i < combos.count; i += 1) {
      const mass = atF32(heroMass, i);
      const callEv = mass > 0 ? atF32(ev, i) / mass : 0;
      const pCall = 1 / (1 + Math.exp(-callEv / DEFENSE_TEMP));
      const reach = atF32(rVil, i);
      rCall[i] = reach * pCall;
      total += reach * (1 - pCall) * mass;
    }
    evalLeaf(called, heroPlayer);
    for (let i = 0; i < combos.count; i += 1) {
      total += atF32(rHero, i) * atF32(ev, i);
    }
    return total;
  };
}

/** @param {number} minB @param {number} maxB @param {(b: number) => number} score */
function optimizeContinuousBetFrac(minB, maxB, score) {
  const grid = Array.from(
    { length: COARSE_POINTS },
    (_, j) => minB * Math.pow(maxB / minB, j / (COARSE_POINTS - 1)),
  );
  let bestIdx = 0;
  let bestEv = -Infinity;
  for (let j = 0; j < COARSE_POINTS; j += 1) {
    const ev = score(at(grid, j));
    if (ev > bestEv) {
      bestEv = ev;
      bestIdx = j;
    }
  }
  let lo = at(grid, Math.max(0, bestIdx - 1));
  let hi = at(grid, Math.min(COARSE_POINTS - 1, bestIdx + 1));
  let x1 = hi - PHI * (hi - lo);
  let x2 = lo + PHI * (hi - lo);
  let f1 = score(x1);
  let f2 = score(x2);
  for (let s = 0; s < GOLDEN_STEPS; s += 1) {
    if (f1 > f2) {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - PHI * (hi - lo);
      f1 = score(x1);
    } else {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + PHI * (hi - lo);
      f2 = score(x2);
    }
  }
  return 0.5 * (lo + hi);
}

/** @param {NLHEState} state @param {FlopSubgameInfo | TurnSubgameInfo} info @param {LegalAction[]} legal @param {readonly [Float32Array, Float32Array]} reaches @param {Float32Array} boardFeats @param {Uint8Array} clusters @param {StreetComboPairs} combos @param {TurnCfvNet} net @param {Float32Array} comboEmb @returns {LegalAction[]} */
export function injectContinuousBet(
  state,
  info,
  legal,
  reaches,
  boardFeats,
  clusters,
  combos,
  net,
  comboEmb,
) {
  const seatBet = state.streetBets[info.actingSeat];
  if (state.currentBet > seatBet) return legal;
  const heroRem = seatStack(state.seats[info.actingSeat]);
  const nearAllIn = seatBet + roundHalfEven(NEAR_ALL_IN_FRAC * heroRem);
  const minRaiseTo = minRaiseToAmount(
    state.currentBet,
    state.lastRaiseSize,
    state.bigBlind,
  );
  const minB = Math.max(
    MIN_BET_FRAC,
    (minRaiseTo - state.currentBet) / state.pot,
  );
  const maxB = Math.min(
    MAX_BET_FRAC,
    (nearAllIn - 1 - state.currentBet) / state.pot,
  );
  if (!(maxB > minB + 0.05)) return legal;
  if (
    !aggregateClusterMass(reaches[0], clusters, combos.count, CS_M0) ||
    !aggregateClusterMass(reaches[1], clusters, combos.count, CS_M1)
  ) {
    return legal;
  }
  const effSpr = Math.min(info.stacks0[0], info.stacks0[1]) / info.pot0;
  const heroPlayer = info.seats[0] === info.actingSeat ? 0 : 1;
  const board = { boardFeats, clusters, comboEmb };
  const score =
    net.embDim > 0
      ? comboBetScorer(reaches, effSpr, heroPlayer, board, combos, net)
      : (/** @type {number} */ b) =>
          scoreCandidateBet(b, effSpr, heroPlayer, boardFeats, net);
  const bStar = optimizeContinuousBetFrac(minB, maxB, score);
  const raiseTo = /** @type {Cents} */ (
    Math.min(
      nearAllIn - 1,
      Math.max(minRaiseTo, state.currentBet + roundHalfEven(bStar * state.pot)),
    )
  );
  const dup = legal.some(
    (a) =>
      a.kind === "raise" &&
      Math.abs(raiseTo - a.raiseTo) <=
        Math.max(Math.trunc(state.bigBlind / 2), Math.trunc(0.12 * a.raiseTo)),
  );
  if (dup) return legal;
  const slot = state.street === 1 ? FLOP_FREE_SLOT : TURN_FREE_SLOT;
  return [...legal, { kind: "raise", actionId: slot, raiseTo }];
}
