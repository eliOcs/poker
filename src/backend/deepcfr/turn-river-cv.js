import { FLOP_COMBOS } from "./river-ranges.js";
import { evalTwoWayFold } from "./river-terminals.js";
import {
  RIVER_CHANCE_DENOM,
  TURN_LIVE_CARDS,
  showdownOneRiver,
} from "./turn-river-index.js";
import { at, atF32, atI32, atU8 } from "./at.js";

/**
 * @typedef {import("./river-terminals.js").ComboPairs} ComboPairs
 * @typedef {import("./turn-river-index.js").BoardShowdownIndex} BoardShowdownIndex
 * @typedef {{
 *   comboCount: number,
 *   nUnits: number,
 *   unitChanceDenom: number,
 *   binOf: readonly [Uint8Array, Uint8Array],
 *   basisCd: readonly [Float32Array[][], Float32Array[][]],
 *   meanCd: readonly [Float32Array[], Float32Array[]],
 *   deltaCv: readonly [Float32Array[], Float32Array[]],
 * }} StreetRunoutCv
 */

export const SAMPLED_RIVERS = 6;
const CV_BINS = 4;

const CV_TMP_EV = new Float32Array(FLOP_COMBOS);
const CV_TMP_MASS = new Float32Array(FLOP_COMBOS);
const CV_BASIS_VEC = new Float32Array(FLOP_COMBOS);

/** @param {Int32Array} order @param {number} [batchSize] */
export function buildStratifiedBatches(order, batchSize = SAMPLED_RIVERS) {
  const n = order.length;
  const stride = Math.ceil(n / batchSize);
  const nBatches = n % batchSize === 0 ? n / batchSize : n;
  return Array.from({ length: nBatches }, (_, b) =>
    Int32Array.from({ length: batchSize }, (__, s) =>
      atI32(order, (b + s * stride) % n),
    ),
  );
}

/** @param {Float32Array} rq @param {Float32Array} rOther @param {BoardShowdownIndex} idx @param {ComboPairs} combos @param {number} nBoards @param {number} evScale @param {Uint8Array} bins */
function assignEquityBins(rq, rOther, idx, combos, nBoards, evScale, bins) {
  CV_TMP_EV.fill(0, 0, combos.count);
  for (let bid = 0; bid < nBoards; bid += 1) {
    showdownOneRiver(bid, rOther, idx, evScale, CV_TMP_EV);
  }
  evalTwoWayFold(CV_TMP_MASS, rOther, 1, combos);
  /** @type {Array<{ i: number, eq: number, w: number }>} */
  const active = [];
  let totW = 0;
  for (let i = 0; i < combos.count; i += 1) {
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

/** @param {BoardShowdownIndex} idx @param {readonly [Float32Array, Float32Array]} roots @param {ComboPairs} combos @param {{ nUnits: number, boardsPerUnit: number, unitChanceDenom: number, boardScale: number }} spec @returns {StreetRunoutCv} */
export function buildStreetRunoutCv(idx, roots, combos, spec) {
  const count = combos.count;
  const { nUnits, boardsPerUnit, unitChanceDenom, boardScale } = spec;
  /** @type {[Uint8Array, Uint8Array]} */
  const binOf = [new Uint8Array(count), new Uint8Array(count)];
  /** @type {[Float32Array[][], Float32Array[][]]} */
  const basisCd = [
    Array.from({ length: CV_BINS }, () =>
      Array.from({ length: nUnits }, () => new Float32Array(count)),
    ),
    Array.from({ length: CV_BINS }, () =>
      Array.from({ length: nUnits }, () => new Float32Array(count)),
    ),
  ];
  /** @type {[Float32Array[], Float32Array[]]} */
  const meanCd = [
    Array.from({ length: CV_BINS }, () => new Float32Array(count)),
    Array.from({ length: CV_BINS }, () => new Float32Array(count)),
  ];
  const invDen = 1 / unitChanceDenom;

  for (let q = 0; q < 2; q += 1) {
    const rq = at(roots, q);
    const rOther = at(roots, 1 - q);
    const bins = at(binOf, q);
    const binMass = assignEquityBins(
      rq,
      rOther,
      idx,
      combos,
      nUnits * boardsPerUnit,
      boardScale * invDen,
      bins,
    );
    for (let b = 0; b < CV_BINS; b += 1) {
      const bm = atF32(binMass, b);
      if (bm <= 1e-18) continue;
      CV_BASIS_VEC.fill(0, 0, count);
      const inv = 1 / bm;
      for (let i = 0; i < count; i += 1) {
        if (atF32(rq, i) > 0 && atU8(bins, i) === b) {
          CV_BASIS_VEC[i] = atF32(rq, i) * inv;
        }
      }
      const meanArr = at(at(meanCd, q), b);
      const basisB = at(at(basisCd, q), b);
      for (let u = 0; u < nUnits; u += 1) {
        const uArr = at(basisB, u);
        for (let s = 0; s < boardsPerUnit; s += 1) {
          showdownOneRiver(
            u * boardsPerUnit + s,
            CV_BASIS_VEC,
            idx,
            boardScale,
            uArr,
          );
        }
        for (let i = 0; i < count; i += 1) {
          meanArr[i] = atF32(meanArr, i) + atF32(uArr, i) * invDen;
        }
      }
    }
  }

  /** @type {[Float32Array[], Float32Array[]]} */
  const deltaCv = [
    Array.from({ length: CV_BINS }, () => new Float32Array(count)),
    Array.from({ length: CV_BINS }, () => new Float32Array(count)),
  ];
  return {
    comboCount: count,
    nUnits,
    unitChanceDenom,
    binOf,
    basisCd,
    meanCd,
    deltaCv,
  };
}

/** @param {BoardShowdownIndex} idx @param {readonly [Float32Array, Float32Array]} roots @param {ComboPairs} combos @returns {StreetRunoutCv} */
export function buildTurnRiverCv(idx, roots, combos) {
  return buildStreetRunoutCv(idx, roots, combos, {
    nUnits: TURN_LIVE_CARDS,
    boardsPerUnit: 1,
    unitChanceDenom: RIVER_CHANCE_DENOM,
    boardScale: 1,
  });
}

/** @param {StreetRunoutCv} cv @param {Int32Array} sampled */
export function prepareBatchDeltaCv(cv, sampled) {
  const sScale = cv.nUnits / sampled.length / cv.unitChanceDenom;
  for (let q = 0; q < 2; q += 1) {
    const basisQ = at(cv.basisCd, q);
    const meanQ = at(cv.meanCd, q);
    const deltaQ = at(cv.deltaCv, q);
    for (let b = 0; b < CV_BINS; b += 1) {
      const dst = at(deltaQ, b);
      dst.set(at(meanQ, b));
      const basisB = at(basisQ, b);
      for (let s = 0; s < sampled.length; s += 1) {
        const rArr = at(basisB, atI32(sampled, s));
        for (let i = 0; i < cv.comboCount; i += 1) {
          dst[i] = atF32(dst, i) - sScale * atF32(rArr, i);
        }
      }
    }
  }
}

/** @param {Float32Array} out @param {Float32Array} oppReach @param {0 | 1} oppSeat @param {number} pot @param {StreetRunoutCv} cv */
export function applyPreSummedCv(out, oppReach, oppSeat, pot, cv) {
  const bins = at(cv.binOf, oppSeat);
  let w0 = 0;
  let w1 = 0;
  let w2 = 0;
  let w3 = 0;
  for (let i = 0; i < cv.comboCount; i += 1) {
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
  for (let i = 0; i < cv.comboCount; i += 1) {
    out[i] =
      atF32(out, i) +
      s0 * atF32(d0, i) +
      s1 * atF32(d1, i) +
      s2 * atF32(d2, i) +
      s3 * atF32(d3, i);
  }
}
