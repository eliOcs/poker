import {
  BUCKET_K as K,
  KIND_SD,
  createBucketTree,
  evalShowdownKFlat,
  locateBucketCutoffs,
  traverseBucketTreeBoth,
} from "./bucket-tree.js";
import {
  FLOP_LIVE_CARDS,
  RIVERS_PER_TURN,
  TURN_CHANCE_DENOM,
  buildFlopRunoutIndex,
  showdownOneFlopBoardBoth,
} from "./flop-runout-index.js";
import { FLOP_COMBOS, RIVER_COMBOS } from "./river-ranges.js";
import { evalTwoWayFold } from "./river-terminals.js";
import { RIVER_PLAYERS_HU } from "./river-tree.js";
import {
  applyPreSummedCv,
  buildStratifiedBatches,
  buildStreetRunoutCv,
  prepareBatchDeltaCv,
} from "./turn-river-cv.js";
import { RIVER_CHANCE_DENOM, TURN_LIVE_CARDS } from "./turn-river-index.js";
import { at, atF32, atI32, atU8 } from "./at.js";

/**
 * @typedef {import("./bucket-tree.js").BucketTreeState} BucketTreeState
 * @typedef {import("./flop-runout-index.js").FlopRunoutIndex} FlopRunoutIndex
 * @typedef {import("./flop-runout-index.js").ThreeCardBoard} ThreeCardBoard
 * @typedef {import("./river-search.js").DcfrOptions} DcfrOptions
 * @typedef {import("./river-terminals.js").ComboPairs} ComboPairs
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {{ turn: BucketTreeState, rivers: Array<BucketTreeState | undefined> }} FlopPay115Leaf
 */

const SAMPLED_TURNS = 5;
const INNER_ITERS = 8;
const MID_BANDS = 5;
const FLOP_LEAF_BETS = [0.75];
const MAX_INNER_TURN_SPR = 10;
const FLOP_BOARD_SCALE = TURN_LIVE_CARDS / RIVERS_PER_TURN / RIVER_CHANCE_DENOM;
const HYBRID_FALLBACK_KR = new Uint8Array([
  0, 2, 4, 4, 6, 6, 8, 8, 10, 10, 12, 12, 13, 14, 15, 15,
]);

/** @template T @param {() => T} make @returns {readonly [T, T]} */
const pair = (make) => [make(), make()];
/** @template T @param {() => T} make @returns {readonly [T[], T[]]} */
const pairRiv = (make) =>
  pair(() => Array.from({ length: RIVERS_PER_TURN }, make));
/** @template T @param {() => T} make @returns {Array<readonly [T, T]>} */
const rivPair = (make) =>
  Array.from({ length: RIVERS_PER_TURN }, () => pair(make));

const X_RIV_BOTH = pair(() => new Float32Array(K));
const U_RIV_BOTH = pair(() => new Float32Array(K));
const CD_TURN = pair(() => new Float32Array(K));
const U_AVG = pair(() => new Float32Array(K));
const PREMIUM = pair(() => new Float32Array(K));
const P_BUF = pair(() => new Float32Array(RIVER_COMBOS + 1));
const H_TURN = pair(() => new Float32Array(K));
const VALID_TURN = pair(() => new Uint8Array(K));
const BT_FLOP = pair(() => new Uint8Array(FLOP_COMBOS));
const EQ_SUM = pair(() => new Float32Array(FLOP_COMBOS));
const EQ_SQ_SUM = pair(() => new Float32Array(FLOP_COMBOS));
const EQ_CNT = new Uint8Array(FLOP_COMBOS);
const V_TURN = pair(() => new Float32Array(FLOP_COMBOS));
const MID_NUM = new Float32Array(MID_BANDS);
const MID_DEN = new Float32Array(MID_BANDS);
const MID_THR = new Float32Array(MID_BANDS);
const HAND_MEAN = new Float32Array(FLOP_COMBOS);
const HAND_VAR = new Float32Array(FLOP_COMBOS);
const H_RIV = pairRiv(() => new Float32Array(K));
const CUT_RIV = pairRiv(() => new Float32Array(K));
const IDX_RIV = rivPair(() => new Int32Array(K));
const FRAC_RIV = rivPair(() => new Float32Array(K));
const VALID_RIV = rivPair(() => new Uint8Array(K));
const PMAT = pairRiv(() => new Float32Array(K * K));
const P_LO = pairRiv(() => new Uint8Array(K));
const P_HI = pairRiv(() => new Uint8Array(K));
const BR_RIV = pairRiv(() => new Uint8Array(RIVER_COMBOS));
const V_RIV = pairRiv(() => new Float32Array(RIVER_COMBOS));

/** @param {number} turnSpr @returns {FlopPay115Leaf} */
function createFlopPay115Leaf(turnSpr) {
  /** @param {number} s @param {number} n */
  const mk = (s, n) => createBucketTree(s, n, FLOP_LEAF_BETS, [], 1, Infinity);
  const turn = mk(Math.min(turnSpr, MAX_INNER_TURN_SPR), FLOP_LIVE_CARDS);
  const nBoards = FLOP_LIVE_CARDS * RIVERS_PER_TURN;
  const rivers = Array.from({ length: turn.tree.nNodes }, (_, nid) =>
    atU8(turn.tree.kind, nid) === KIND_SD && atF32(turn.tree.remSpr, nid) > 1e-5
      ? mk(atF32(turn.tree.remSpr, nid), nBoards)
      : undefined,
  );
  return { turn, rivers };
}

/** @param {Float32Array} dst @param {Float32Array} xSrc @param {number} xOff @param {0 | 1} opp @param {number} s */
function projectOppToRiverInto(dst, xSrc, xOff, opp, s) {
  const pOpp = at(PMAT[opp], s);
  const oLo = at(P_LO[opp], s);
  const oHi = at(P_HI[opp], s);
  dst.fill(0);
  for (let kt = 0; kt < K; kt += 1) {
    const xk = /** @type {number} */ (xSrc[xOff + kt]);
    if (xk === 0) continue;
    const row = kt * K;
    const hi = /** @type {number} */ (oHi[kt]);
    for (let kr = /** @type {number} */ (oLo[kt]); kr <= hi; kr += 1) {
      dst[kr] =
        /** @type {number} */ (dst[kr]) +
        xk * /** @type {number} */ (pOpp[row + kr]);
    }
  }
}

/** @param {Float32Array} dst @param {number} dOff @param {Float32Array} uRiv @param {0 | 1} seat @param {number} s @param {number} scale */
function pullBackRiverValue(dst, dOff, uRiv, seat, s, scale) {
  const pMe = at(PMAT[seat], s);
  const mLo = at(P_LO[seat], s);
  const mHi = at(P_HI[seat], s);
  for (let kt = 0; kt < K; kt += 1) {
    const row = kt * K;
    const hi = /** @type {number} */ (mHi[kt]);
    let acc = 0;
    for (let kr = /** @type {number} */ (mLo[kt]); kr <= hi; kr += 1) {
      acc +=
        /** @type {number} */ (pMe[row + kr]) *
        /** @type {number} */ (uRiv[kr]);
    }
    dst[dOff + kt] = /** @type {number} */ (dst[dOff + kt]) + scale * acc;
  }
}

/** @param {number} bid @param {number} s @param {Float32Array} r0 @param {Float32Array} r1 @param {FlopRunoutIndex} idx */
function gatherOneRiver(bid, s, r0, r1, idx) {
  const sti = at(idx.sortedIdx, bid);
  const we = at(idx.winEnd, bid);
  const ls = at(idx.loseStart, bid);
  const v0 = at(V_RIV[0], s);
  const v1 = at(V_RIV[1], s);
  const [p0, p1] = P_BUF;
  const [vt0, vt1] = V_TURN;
  let m0 = 0;
  let m1 = 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const fi = /** @type {number} */ (sti[i]);
    const a0 = /** @type {number} */ (r0[fi]);
    const a1 = /** @type {number} */ (r1[fi]);
    v0[i] = a0;
    v1[i] = a1;
    p0[i + 1] = m0 += a0;
    p1[i + 1] = m1 += a1;
    vt0[fi] = a0;
    vt1[fi] = a1;
  }
  const h0 = at(H_RIV[0], s).fill(0);
  const h1 = at(H_RIV[1], s).fill(0);
  const c0 = at(CUT_RIV[0], s).fill(0);
  const c1 = at(CUT_RIV[1], s).fill(0);
  const b0 = at(BR_RIV[0], s);
  const b1 = at(BR_RIV[1], s);
  const [es0, es1] = EQ_SUM;
  const [eq20, eq21] = EQ_SQ_SUM;
  const invM1 = m1 > 1e-20 ? 1 / m1 : 0;
  const invM0 = m0 > 1e-20 ? 1 / m0 : 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const fi = /** @type {number} */ (sti[i]);
    const wIdx = /** @type {number} */ (we[i]);
    const lIdx = /** @type {number} */ (ls[i]);
    const raw0 =
      0.5 * /** @type {number} */ (p1[wIdx]) +
      0.5 * /** @type {number} */ (p1[lIdx]);
    const raw1 =
      0.5 * /** @type {number} */ (p0[wIdx]) +
      0.5 * /** @type {number} */ (p0[lIdx]);
    const e0 = invM1 > 0 ? raw0 * invM1 : raw1 * invM0;
    const e1 = invM0 > 0 ? raw1 * invM0 : raw0 * invM1;
    es0[fi] = /** @type {number} */ (es0[fi]) + e0;
    es1[fi] = /** @type {number} */ (es1[fi]) + e1;
    eq20[fi] = /** @type {number} */ (eq20[fi]) + e0 * e0;
    eq21[fi] = /** @type {number} */ (eq21[fi]) + e1 * e1;
    EQ_CNT[fi] = /** @type {number} */ (EQ_CNT[fi]) + 1;
    const k0 = Math.min(K - 1, (e0 * K) | 0);
    const k1 = Math.min(K - 1, (e1 * K) | 0);
    b0[i] = k0;
    b1[i] = k1;
    const vi0 = /** @type {number} */ (v0[i]);
    const vi1 = /** @type {number} */ (v1[i]);
    h0[k0] = /** @type {number} */ (h0[k0]) + vi0;
    h1[k1] = /** @type {number} */ (h1[k1]) + vi1;
    c0[k0] = /** @type {number} */ (c0[k0]) + vi0 * raw0;
    c1[k1] = /** @type {number} */ (c1[k1]) + vi1 * raw1;
  }
  const hR = [h0, h1];
  const cR = [c0, c1];
  const mOpp = [m1, m0];
  const [vS, iS, fS] = [at(VALID_RIV, s), at(IDX_RIV, s), at(FRAC_RIV, s)];
  for (const seat of /** @type {const} */ ([0, 1])) {
    const opp = seat === 0 ? 1 : 0;
    locateBucketCutoffs(
      at(hR, seat),
      at(hR, opp),
      at(cR, seat),
      vS[seat],
      iS[seat],
      fS[seat],
      at(mOpp, seat),
    );
  }
}

/** @param {number} mu @param {number} vr */
function hybridTurnBucket(mu, vr) {
  if (mu < 0.2) return mu < 0.1 ? 0 : 1;
  if (mu >= 0.8) return 12 + Math.min(3, ((mu - 0.8) * 20) | 0);
  const mb = Math.min(MID_BANDS - 1, (((mu - 0.2) / 0.6) * MID_BANDS) | 0);
  return 2 + mb * 2 + (vr > atF32(MID_THR, mb) ? 1 : 0);
}

/** @param {Float32Array} vT @param {Float32Array} es @param {Float32Array} eq2 */
function computeMidThresholds(vT, es, eq2) {
  MID_NUM.fill(0);
  MID_DEN.fill(0);
  for (let fi = 0; fi < FLOP_COMBOS; fi += 1) {
    const cnt = atU8(EQ_CNT, fi);
    if (cnt === 0) continue;
    const invC = 1 / cnt;
    const mu = atF32(es, fi) * invC;
    const vr = Math.max(0, atF32(eq2, fi) * invC - mu * mu);
    HAND_MEAN[fi] = mu;
    HAND_VAR[fi] = vr;
    const w = atF32(vT, fi);
    if (w > 0 && mu >= 0.2 && mu < 0.8) {
      const mb = Math.min(MID_BANDS - 1, (((mu - 0.2) / 0.6) * MID_BANDS) | 0);
      MID_NUM[mb] = atF32(MID_NUM, mb) + w * vr;
      MID_DEN[mb] = atF32(MID_DEN, mb) + w;
    }
  }
  for (let mb = 0; mb < MID_BANDS; mb += 1) {
    const d = atF32(MID_DEN, mb);
    MID_THR[mb] = d > 1e-20 ? atF32(MID_NUM, mb) / d : 0.02;
  }
}

/** @param {0 | 1} seat */
function buildSeatHybridBuckets(seat) {
  const hT = H_TURN[seat].fill(0);
  const bt = BT_FLOP[seat];
  const vT = V_TURN[seat];
  computeMidThresholds(vT, EQ_SUM[seat], EQ_SQ_SUM[seat]);
  let m = 0;
  for (let fi = 0; fi < FLOP_COMBOS; fi += 1) {
    if (atU8(EQ_CNT, fi) === 0) continue;
    const kt = hybridTurnBucket(atF32(HAND_MEAN, fi), atF32(HAND_VAR, fi));
    bt[fi] = kt;
    const a = atF32(vT, fi);
    hT[kt] = atF32(hT, kt) + a;
    m += a;
  }
  const vk = VALID_TURN[seat];
  for (let k = 0; k < K; k += 1) vk[k] = atF32(hT, k) > 1e-20 ? 1 : 0;
  return m;
}

/** @param {Float32Array} pm @param {Uint8Array} loA @param {Uint8Array} hiA @param {number} kt */
function normalizePmatRow(pm, loA, hiA, kt) {
  const row = kt * K;
  let rsum = 0;
  let lo = K;
  let hi = 0;
  for (let kr = 0; kr < K; kr += 1) {
    const v = atF32(pm, row + kr);
    if (v > 0) {
      rsum += v;
      if (kr < lo) lo = kr;
      if (kr > hi) hi = kr;
    }
  }
  if (rsum > 1e-20) {
    const inv = 1 / rsum;
    for (let kr = lo; kr <= hi; kr += 1)
      pm[row + kr] = atF32(pm, row + kr) * inv;
    loA[kt] = lo;
    hiA[kt] = hi;
  } else {
    const fb = atU8(HYBRID_FALLBACK_KR, kt);
    pm[row + fb] = 1;
    loA[kt] = fb;
    hiA[kt] = fb;
  }
}

/** @param {number} t @param {FlopRunoutIndex} idx */
function buildTransitionMatrices(t, idx) {
  for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
    const sti = at(idx.sortedIdx, t * RIVERS_PER_TURN + s);
    for (let seat = 0; seat < 2; seat += 1) {
      const pm = at(at(PMAT, seat), s).fill(0);
      const loA = at(at(P_LO, seat), s);
      const hiA = at(at(P_HI, seat), s);
      const bt = at(BT_FLOP, seat);
      const br = at(at(BR_RIV, seat), s);
      const vr = at(at(V_RIV, seat), s);
      for (let i = 0; i < RIVER_COMBOS; i += 1) {
        const w = atF32(vr, i);
        if (w !== 0) {
          const idxK = atU8(bt, atI32(sti, i)) * K + atU8(br, i);
          pm[idxK] = atF32(pm, idxK) + w;
        }
      }
      for (let kt = 0; kt < K; kt += 1) normalizePmatRow(pm, loA, hiA, kt);
    }
  }
}

/** @param {Float32Array} dst @param {Float32Array} src @param {number} w */
function addScaledK(dst, src, w) {
  for (let k = 0; k < K; k += 1) dst[k] = atF32(dst, k) + w * atF32(src, k);
}

/** @param {FlopPay115Leaf} leaf @param {number} t */
function traverseTurnBucketsBoth(leaf, t) {
  const invRpt = 1 / RIVERS_PER_TURN;
  const oppRoots = /** @type {const} */ ([H_TURN[1], H_TURN[0]]);
  traverseBucketTreeBoth(
    leaf.turn,
    t,
    VALID_TURN,
    oppRoots,
    at(IDX_RIV, 0),
    at(FRAC_RIV, 0),
    (nid, nOff) => {
      let turnSum = 0;
      for (let k = 0; k < K; k += 1) {
        leaf.turn.uBuf[nOff + k] = 0;
        leaf.turn.uBuf1[nOff + k] = 0;
        turnSum +=
          atF32(leaf.turn.xBuf, nOff + k) + atF32(leaf.turn.xBuf1, nOff + k);
      }
      if (turnSum <= 1e-18) return;
      const riv = at(leaf.rivers, nid);
      const sc = atF32(leaf.turn.tree.pot, nid) * invRpt;
      for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
        projectOppToRiverInto(X_RIV_BOTH[0], leaf.turn.xBuf, nOff, 1, s);
        projectOppToRiverInto(X_RIV_BOTH[1], leaf.turn.xBuf1, nOff, 0, s);
        const iks = at(IDX_RIV, s);
        const fks = at(FRAC_RIV, s);
        if (riv) {
          traverseBucketTreeBoth(
            riv,
            t * RIVERS_PER_TURN + s,
            at(VALID_RIV, s),
            X_RIV_BOTH,
            iks,
            fks,
          );
          pullBackRiverValue(leaf.turn.uBuf, nOff, riv.uBuf, 0, s, sc);
          pullBackRiverValue(leaf.turn.uBuf1, nOff, riv.uBuf1, 1, s, sc);
        } else {
          evalShowdownKFlat(
            U_RIV_BOTH[0],
            0,
            X_RIV_BOTH[0],
            0,
            0.5,
            iks[0],
            fks[0],
          );
          evalShowdownKFlat(
            U_RIV_BOTH[1],
            0,
            X_RIV_BOTH[1],
            0,
            0.5,
            iks[1],
            fks[1],
          );
          pullBackRiverValue(leaf.turn.uBuf, nOff, U_RIV_BOTH[0], 0, s, sc);
          pullBackRiverValue(leaf.turn.uBuf1, nOff, U_RIV_BOTH[1], 1, s, sc);
        }
      }
    },
  );
}

/** @param {FlopPay115Leaf} leaf @param {number} t @param {readonly [number, number]} mTurn */
function solveInnerTurnBoth(leaf, t, mTurn) {
  U_AVG[0].fill(0);
  U_AVG[1].fill(0);
  if (mTurn[0] > 1e-18 && mTurn[1] > 1e-18) {
    let wSum = 0;
    for (let m = 1; m <= INNER_ITERS; m += 1) {
      traverseTurnBucketsBoth(leaf, t);
      addScaledK(U_AVG[0], leaf.turn.uBuf, m);
      addScaledK(U_AVG[1], leaf.turn.uBuf1, m);
      wSum += m;
    }
    const invW = 1 / wSum;
    for (let k = 0; k < K; k += 1) {
      U_AVG[0][k] = atF32(U_AVG[0], k) * invW;
      U_AVG[1][k] = atF32(U_AVG[1], k) * invW;
    }
    return;
  }
  traverseTurnBucketsBoth(leaf, t);
  if (mTurn[1] > 1e-18) U_AVG[0].set(leaf.turn.uBuf.subarray(0, K));
  if (mTurn[0] > 1e-18) U_AVG[1].set(leaf.turn.uBuf1.subarray(0, K));
}

/** @param {readonly [number, number]} mTurn */
function computeCheckdownTurn(mTurn) {
  const invRpt = 1 / RIVERS_PER_TURN;
  for (const seat of /** @type {const} */ ([0, 1])) {
    const opp = seat === 0 ? 1 : 0;
    const cd = CD_TURN[seat].fill(0);
    if (mTurn[opp] <= 1e-18) continue;
    for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
      projectOppToRiverInto(X_RIV_BOTH[0], H_TURN[opp], 0, opp, s);
      const ik = at(IDX_RIV, s)[seat];
      const fk = at(FRAC_RIV, s)[seat];
      evalShowdownKFlat(U_RIV_BOTH[0], 0, X_RIV_BOTH[0], 0, 0.5, ik, fk);
      pullBackRiverValue(cd, 0, U_RIV_BOTH[0], seat, s, invRpt);
    }
  }
}

/** @param {readonly [number, number]} mTurn */
function finalizeTurnPremiums(mTurn) {
  for (const seat of /** @type {const} */ ([0, 1])) {
    const oppMass = mTurn[seat === 0 ? 1 : 0];
    const prem = PREMIUM[seat];
    if (oppMass <= 1e-18) {
      prem.fill(0);
      continue;
    }
    const vkMe = VALID_TURN[seat];
    for (let k = 0; k < K; k += 1) {
      prem[k] =
        atU8(vkMe, k) !== 0
          ? (atF32(U_AVG[seat], k) - atF32(CD_TURN[seat], k)) / oppMass
          : 0;
    }
  }
}

/** @param {FlopPay115Leaf} leaf @param {number} t @param {readonly [Float32Array, Float32Array]} reaches @param {FlopRunoutIndex} idx @param {number} scale @param {Float32Array} out0 @param {Float32Array} out1 */
function evalTurnBoth(leaf, t, reaches, idx, scale, out0, out1) {
  EQ_CNT.fill(0);
  for (const seat of /** @type {const} */ ([0, 1])) {
    EQ_SUM[seat].fill(0);
    EQ_SQ_SUM[seat].fill(0);
    V_TURN[seat].fill(0);
  }
  for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
    gatherOneRiver(t * RIVERS_PER_TURN + s, s, reaches[0], reaches[1], idx);
  }
  /** @type {readonly [number, number]} */
  const mTurn = [buildSeatHybridBuckets(0), buildSeatHybridBuckets(1)];
  if (mTurn[0] <= 1e-18 && mTurn[1] <= 1e-18) return;
  buildTransitionMatrices(t, idx);
  computeCheckdownTurn(mTurn);
  solveInnerTurnBoth(leaf, t, mTurn);
  finalizeTurnPremiums(mTurn);
  const base = t * RIVERS_PER_TURN;
  const sd = showdownOneFlopBoardBoth;
  for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
    sd(base + s, reaches, idx, scale, out0, out1, PREMIUM, BT_FLOP);
  }
}

/** @param {Float32Array} r */
function sumFlopMass(r) {
  let s = 0;
  for (let i = 0; i < FLOP_COMBOS; i += 1) s += atF32(r, i);
  return s;
}

/** @param {Float32Array} out @param {Float32Array} oppReach @param {number} oppMass @param {ComboPairs} combos */
function initFoldBaseline(out, oppReach, oppMass, combos) {
  if (oppMass > 1e-18) evalTwoWayFold(out, oppReach, 0.5, combos);
  else out.fill(0, 0, FLOP_COMBOS);
}

/** @param {ThreeCardBoard} board3 @param {readonly [Float32Array, Float32Array]} roots @param {ComboPairs} combos @returns {DcfrOptions} */
export function flopPay115Options(board3, roots, combos) {
  const idx = buildFlopRunoutIndex(board3);
  const cv = buildStreetRunoutCv(idx, roots, combos, {
    nUnits: FLOP_LIVE_CARDS,
    boardsPerUnit: RIVERS_PER_TURN,
    unitChanceDenom: TURN_CHANCE_DENOM,
    boardScale: FLOP_BOARD_SCALE,
  });
  const batches = buildStratifiedBatches(idx.turnOrder, SAMPLED_TURNS);
  /** @type {Map<Extract<ShowdownNode, { arity: 2 }>, FlopPay115Leaf | undefined>} */
  const leafByNode = new Map();
  let sampled = at(batches, 0);
  prepareBatchDeltaCv(cv, sampled);

  /** @param {Extract<ShowdownNode, { arity: 2 }>} node @param {[Float32Array, Float32Array]} reaches @param {Float32Array} out0 @param {Float32Array} out1 */
  const evalShowdownBoth = (node, reaches, out0, out1) => {
    const s0 = sumFlopMass(reaches[0]);
    const s1 = sumFlopMass(reaches[1]);
    if (s0 <= 1e-18 && s1 <= 1e-18) {
      out0.fill(0, 0, FLOP_COMBOS);
      out1.fill(0, 0, FLOP_COMBOS);
      return;
    }
    const cMin = Math.min(node.contribs[0], node.contribs[1]);
    if (!leafByNode.has(node)) {
      const spr = node.effRemRatio / (1 + 2 * cMin);
      leafByNode.set(node, spr > 1e-5 ? createFlopPay115Leaf(spr) : undefined);
    }
    const leaf = leafByNode.get(node);
    const pot = 1 + 2 * cMin;
    initFoldBaseline(out0, reaches[1], s1, combos);
    initFoldBaseline(out1, reaches[0], s0, combos);
    const scale =
      (pot * (FLOP_LIVE_CARDS / sampled.length) * FLOP_BOARD_SCALE) /
      TURN_CHANCE_DENOM;
    const sd = showdownOneFlopBoardBoth;
    for (let i = 0; i < sampled.length; i += 1) {
      const t = atI32(sampled, i);
      if (leaf) evalTurnBoth(leaf, t, reaches, idx, scale, out0, out1);
      else {
        const base = t * RIVERS_PER_TURN;
        for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
          sd(base + s, reaches, idx, scale, out0, out1);
        }
      }
    }
    if (s1 > 1e-18) applyPreSummedCv(out0, reaches[1], 1, pot, cv);
    if (s0 > 1e-18) applyPreSummedCv(out1, reaches[0], 0, pot, cv);
  };

  return {
    iters: 80,
    warmup: 16,
    players: RIVER_PLAYERS_HU,
    onIter: (t) => {
      sampled = at(batches, (t - 1) % batches.length);
      prepareBatchDeltaCv(cv, sampled);
    },
    evalBoth: (node, reaches, out0, out1) => {
      const twoNode = /** @type {Extract<typeof node, { arity: 2 }>} */ (node);
      if (twoNode.kind === "fold") {
        const [c0, c1] = twoNode.contribs;
        const w = twoNode.winner;
        evalTwoWayFold(out0, reaches[1], w === 0 ? 1 + c1 : -c0, combos);
        evalTwoWayFold(out1, reaches[0], w === 1 ? 1 + c0 : -c1, combos);
        return;
      }
      evalShowdownBoth(twoNode, reaches, out0, out1);
    },
  };
}
