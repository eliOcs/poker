import { TURN_COMBOS } from "./river-ranges.js";
import { evalTwoWayFold } from "./river-terminals.js";
import {
  RIVER_CHANCE_DENOM,
  TURN_LIVE_CARDS,
  buildTurnRiverIndex,
  showdownOneRiver,
} from "./turn-river-index.js";
import { at, atF32, atI32, atU8 } from "./at.js";

/**
 * @typedef {import("./river-search.js").DcfrOptions} DcfrOptions
 * @typedef {import("./river-terminals.js").ComboPairs} ComboPairs
 * @typedef {import("./turn-river-index.js").FourCardBoard} FourCardBoard
 * @typedef {import("./turn-river-index.js").TurnRiverIndex} TurnRiverIndex
 * @typedef {{
 *   binOf: readonly [Uint8Array, Uint8Array],
 *   basisCd: readonly [Float32Array[][], Float32Array[][]],
 *   meanCd: readonly [Float32Array[], Float32Array[]],
 *   deltaCv: readonly [Float32Array[], Float32Array[]],
 * }} TurnRiverCv
 */

const SAMPLED_RIVERS = 6;
const CV_BINS = 4;
const MIN_LEAF_SPR = 1e-5;

const CV_TMP_EV = new Float32Array(TURN_COMBOS);
const CV_TMP_MASS = new Float32Array(TURN_COMBOS);
const CV_BASIS_VEC = new Float32Array(TURN_COMBOS);

/** @param {Int32Array} riverOrder */
function buildStratifiedBatches(riverOrder) {
  const nBatches = TURN_LIVE_CARDS / SAMPLED_RIVERS;
  const batches = Array.from(
    { length: nBatches },
    () => new Int32Array(SAMPLED_RIVERS),
  );
  for (let i = 0; i < TURN_LIVE_CARDS; i += 1) {
    at(batches, i % nBatches)[Math.floor(i / nBatches)] = atI32(riverOrder, i);
  }
  return batches;
}

/** @param {Float32Array} rq @param {Float32Array} rOther @param {TurnRiverIndex} idx @param {ComboPairs} combos @param {Uint8Array} bins */
function assignEquityBins(rq, rOther, idx, combos, bins) {
  CV_TMP_EV.fill(0);
  for (let r = 0; r < TURN_LIVE_CARDS; r += 1) {
    showdownOneRiver(r, rOther, idx, 1 / RIVER_CHANCE_DENOM, CV_TMP_EV);
  }
  evalTwoWayFold(CV_TMP_MASS, rOther, 1, combos);
  /** @type {Array<{ i: number, eq: number, w: number }>} */
  const active = [];
  let totW = 0;
  for (let i = 0; i < TURN_COMBOS; i += 1) {
    const w = atF32(rq, i);
    if (w <= 0) continue;
    const m = atF32(CV_TMP_MASS, i);
    active.push({ i, eq: m > 1e-18 ? atF32(CV_TMP_EV, i) / m : 0, w });
    totW += w;
  }
  active.sort((a, b) => a.eq - b.eq);
  const binMass = new Float32Array(CV_BINS);
  let acc = 0;
  for (const item of active) {
    const b = Math.min(CV_BINS - 1, Math.floor((acc / totW) * CV_BINS));
    bins[item.i] = b;
    binMass[b] = atF32(binMass, b) + item.w;
    acc += item.w;
  }
  return binMass;
}

/** @param {TurnRiverIndex} idx @param {readonly [Float32Array, Float32Array]} roots @param {ComboPairs} combos @returns {TurnRiverCv} */
function buildTurnRiverCv(idx, roots, combos) {
  /** @type {[Uint8Array, Uint8Array]} */
  const binOf = [new Uint8Array(TURN_COMBOS), new Uint8Array(TURN_COMBOS)];
  /** @type {[Float32Array[][], Float32Array[][]]} */
  const basisCd = [
    Array.from({ length: CV_BINS }, () =>
      Array.from(
        { length: TURN_LIVE_CARDS },
        () => new Float32Array(TURN_COMBOS),
      ),
    ),
    Array.from({ length: CV_BINS }, () =>
      Array.from(
        { length: TURN_LIVE_CARDS },
        () => new Float32Array(TURN_COMBOS),
      ),
    ),
  ];
  /** @type {[Float32Array[], Float32Array[]]} */
  const meanCd = [
    Array.from({ length: CV_BINS }, () => new Float32Array(TURN_COMBOS)),
    Array.from({ length: CV_BINS }, () => new Float32Array(TURN_COMBOS)),
  ];
  const invDen = 1 / RIVER_CHANCE_DENOM;

  for (let q = 0; q < 2; q += 1) {
    const rq = at(roots, q);
    const rOther = at(roots, 1 - q);
    const bins = at(binOf, q);
    const binMass = assignEquityBins(rq, rOther, idx, combos, bins);
    for (let b = 0; b < CV_BINS; b += 1) {
      const bm = atF32(binMass, b);
      if (bm <= 1e-18) continue;
      CV_BASIS_VEC.fill(0);
      const inv = 1 / bm;
      for (let i = 0; i < TURN_COMBOS; i += 1) {
        if (atF32(rq, i) > 0 && atU8(bins, i) === b) {
          CV_BASIS_VEC[i] = atF32(rq, i) * inv;
        }
      }
      const meanArr = at(at(meanCd, q), b);
      const basisB = at(at(basisCd, q), b);
      for (let r = 0; r < TURN_LIVE_CARDS; r += 1) {
        const rArr = at(basisB, r);
        showdownOneRiver(r, CV_BASIS_VEC, idx, 1, rArr);
        for (let i = 0; i < TURN_COMBOS; i += 1) {
          meanArr[i] = atF32(meanArr, i) + atF32(rArr, i) * invDen;
        }
      }
    }
  }

  /** @type {[Float32Array[], Float32Array[]]} */
  const deltaCv = [
    Array.from({ length: CV_BINS }, () => new Float32Array(TURN_COMBOS)),
    Array.from({ length: CV_BINS }, () => new Float32Array(TURN_COMBOS)),
  ];
  return { binOf, basisCd, meanCd, deltaCv };
}

/** @param {TurnRiverCv} cv @param {Int32Array} sampled */
function prepareBatchDeltaCv(cv, sampled) {
  const kr = sampled.length;
  const sScale = TURN_LIVE_CARDS / kr / RIVER_CHANCE_DENOM;
  for (let q = 0; q < 2; q += 1) {
    const basisQ = at(cv.basisCd, q);
    const meanQ = at(cv.meanCd, q);
    const deltaQ = at(cv.deltaCv, q);
    for (let b = 0; b < CV_BINS; b += 1) {
      const dst = at(deltaQ, b);
      dst.set(at(meanQ, b));
      const basisB = at(basisQ, b);
      for (let s = 0; s < kr; s += 1) {
        const rArr = at(basisB, atI32(sampled, s));
        for (let i = 0; i < TURN_COMBOS; i += 1) {
          dst[i] = atF32(dst, i) - sScale * atF32(rArr, i);
        }
      }
    }
  }
}

/** @param {Float32Array} out @param {Float32Array} oppReach @param {0 | 1} oppSeat @param {number} pot @param {TurnRiverCv} cv */
function applyPreSummedCv(out, oppReach, oppSeat, pot, cv) {
  const bins = at(cv.binOf, oppSeat);
  let w0 = 0;
  let w1 = 0;
  let w2 = 0;
  let w3 = 0;
  for (let i = 0; i < TURN_COMBOS; i += 1) {
    const r = atF32(oppReach, i);
    if (r === 0) continue;
    const b = atU8(bins, i);
    if (b === 0) w0 += r;
    else if (b === 1) w1 += r;
    else if (b === 2) w2 += r;
    else w3 += r;
  }
  const delta = at(cv.deltaCv, oppSeat);
  const d0 = at(delta, 0);
  const d1 = at(delta, 1);
  const d2 = at(delta, 2);
  const d3 = at(delta, 3);
  const s0 = pot * w0;
  const s1 = pot * w1;
  const s2 = pot * w2;
  const s3 = pot * w3;
  for (let i = 0; i < TURN_COMBOS; i += 1) {
    out[i] =
      atF32(out, i) +
      s0 * atF32(d0, i) +
      s1 * atF32(d1, i) +
      s2 * atF32(d2, i) +
      s3 * atF32(d3, i);
  }
}

/** @param {FourCardBoard} board4 @param {readonly [Float32Array, Float32Array]} roots @param {ComboPairs} combos @param {DcfrOptions} base @returns {DcfrOptions} */
export function withTurnRiverAllIn(board4, roots, combos, base) {
  const idx = buildTurnRiverIndex(board4);
  const cv = buildTurnRiverCv(idx, roots, combos);
  const batches = buildStratifiedBatches(idx.riverOrder);
  let sampled = at(batches, 0);
  prepareBatchDeltaCv(cv, sampled);
  const scaleBase = TURN_LIVE_CARDS / SAMPLED_RIVERS / RIVER_CHANCE_DENOM;

  return {
    ...base,
    onIter: (t) => {
      sampled = at(batches, (t - 1) % batches.length);
      prepareBatchDeltaCv(cv, sampled);
    },
    evalLeaf: (node, reaches, player, out) => {
      if (
        node.kind === "showdown" &&
        node.arity === 2 &&
        node.effRemRatio <= MIN_LEAF_SPR
      ) {
        const opp = player === 0 ? 1 : 0;
        const oppR = reaches[opp];
        const pot = 1 + 2 * Math.min(node.contribs[0], node.contribs[1]);
        evalTwoWayFold(out, oppR, 0.5, combos);
        const scale = pot * scaleBase;
        for (let s = 0; s < SAMPLED_RIVERS; s += 1) {
          showdownOneRiver(atI32(sampled, s), oppR, idx, scale, out);
        }
        applyPreSummedCv(out, oppR, opp, pot, cv);
        return;
      }
      base.evalLeaf(node, reaches, player, out);
    },
  };
}
