import {
  BUCKET_K as K,
  KIND_SD,
  createBucketTree,
  evalShowdownKFlat,
  locateBucketCutoffs,
  traverseBucketTree,
} from "./bucket-tree.js";
import {
  FLOP_LIVE_CARDS,
  RIVERS_PER_TURN,
  TURN_CHANCE_DENOM,
  buildFlopRunoutIndex,
} from "./flop-runout-index.js";
import { FLOP_COMBOS, RIVER_COMBOS } from "./river-ranges.js";
import { dispatchTwoWayTerminal, evalTwoWayFold } from "./river-terminals.js";
import { RIVER_PLAYERS_HU } from "./river-tree.js";
import {
  applyPreSummedCv,
  buildStratifiedBatches,
  buildStreetRunoutCv,
  prepareBatchDeltaCv,
} from "./turn-river-cv.js";
import {
  RIVER_CHANCE_DENOM,
  TURN_LIVE_CARDS,
  showdownOneRiver,
} from "./turn-river-index.js";
import { at, atF32, atI32, atU8 } from "./at.js";

/**
 * @typedef {import("./bucket-tree.js").BucketTreeState} BucketTreeState
 * @typedef {import("./flop-runout-index.js").FlopRunoutIndex} FlopRunoutIndex
 * @typedef {import("./flop-runout-index.js").ThreeCardBoard} ThreeCardBoard
 * @typedef {import("./river-search.js").DcfrOptions} DcfrOptions
 * @typedef {import("./river-terminals.js").ComboPairs} ComboPairs
 * @typedef {import("./river-terminals.js").TwoWayShowdownEvaluator} TwoWayShowdownEvaluator
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {{ turn: BucketTreeState, rivers: Array<BucketTreeState | undefined> }} FlopPay115Leaf
 */

const SAMPLED_TURNS = 5;
const INNER_ITERS = 4;
const FLOP_LEAF_BETS = [0.75];
/** @type {readonly number[]} */
const NO_RAISES = [];
const FLOP_BOARD_SCALE = TURN_LIVE_CARDS / RIVERS_PER_TURN / RIVER_CHANCE_DENOM;

/** @template T @param {() => T} make @returns {readonly [T[], T[]]} */
const pairRiv = (make) => [
  Array.from({ length: RIVERS_PER_TURN }, make),
  Array.from({ length: RIVERS_PER_TURN }, make),
];

const X_RIV = new Float32Array(K);
const U_RIV = new Float32Array(K);
const CD_TURN = new Float32Array(K);
const U_AVG = new Float32Array(K);
const PREMIUM = new Float32Array(K);
/** @type {readonly [Float32Array, Float32Array]} */
const P_BUF = [
  new Float32Array(RIVER_COMBOS + 1),
  new Float32Array(RIVER_COMBOS + 1),
];
/** @type {readonly [Float32Array, Float32Array]} */
const H_TURN = [new Float32Array(K), new Float32Array(K)];
/** @type {readonly [Uint8Array, Uint8Array]} */
const VALID_TURN = [new Uint8Array(K), new Uint8Array(K)];
/** @type {readonly [Uint8Array, Uint8Array]} */
const BT_FLOP = [new Uint8Array(FLOP_COMBOS), new Uint8Array(FLOP_COMBOS)];
/** @type {readonly [Float32Array, Float32Array]} */
const EQ_SUM = [new Float32Array(FLOP_COMBOS), new Float32Array(FLOP_COMBOS)];
const EQ_CNT = new Uint8Array(FLOP_COMBOS);
/** @type {readonly [Float32Array, Float32Array]} */
const V_TURN = [new Float32Array(FLOP_COMBOS), new Float32Array(FLOP_COMBOS)];
const H_RIV = pairRiv(() => new Float32Array(K));
const CUT_RIV = pairRiv(() => new Float32Array(K));
const IDX_RIV = pairRiv(() => new Int32Array(K));
const FRAC_RIV = pairRiv(() => new Float32Array(K));
const VALID_RIV = pairRiv(() => new Uint8Array(K));
const PMAT = pairRiv(() => new Float32Array(K * K));
const P_LO = pairRiv(() => new Uint8Array(K));
const P_HI = pairRiv(() => new Uint8Array(K));
const BR_RIV = pairRiv(() => new Uint8Array(RIVER_COMBOS));
const BT_RIV = pairRiv(() => new Uint8Array(RIVER_COMBOS));
const V_RIV = pairRiv(() => new Float32Array(RIVER_COMBOS));

/** @param {number} turnSpr @returns {FlopPay115Leaf} */
function createFlopPay115Leaf(turnSpr) {
  const turn = createBucketTree(
    turnSpr,
    FLOP_LIVE_CARDS,
    FLOP_LEAF_BETS,
    NO_RAISES,
    1,
  );
  const nBoards = FLOP_LIVE_CARDS * RIVERS_PER_TURN;
  const rivers = Array.from({ length: turn.tree.nNodes }, (_, nid) =>
    atU8(turn.tree.kind, nid) === KIND_SD && atF32(turn.tree.remSpr, nid) > 1e-5
      ? createBucketTree(
          atF32(turn.tree.remSpr, nid),
          nBoards,
          FLOP_LEAF_BETS,
          NO_RAISES,
          1,
        )
      : undefined,
  );
  return { turn, rivers };
}

/** @param {Float32Array} xSrc @param {number} xOff @param {0 | 1} opp @param {number} s */
function projectOppToRiver(xSrc, xOff, opp, s) {
  const pOpp = at(PMAT[opp], s);
  const oLo = at(P_LO[opp], s);
  const oHi = at(P_HI[opp], s);
  X_RIV.fill(0);
  for (let kt = 0; kt < K; kt += 1) {
    const xk = atF32(xSrc, xOff + kt);
    if (xk === 0) continue;
    const row = kt * K;
    const hi = atU8(oHi, kt);
    for (let kr = atU8(oLo, kt); kr <= hi; kr += 1) {
      X_RIV[kr] = atF32(X_RIV, kr) + xk * atF32(pOpp, row + kr);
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
    const hi = atU8(mHi, kt);
    let acc = 0;
    for (let kr = atU8(mLo, kt); kr <= hi; kr += 1) {
      acc += atF32(pMe, row + kr) * atF32(uRiv, kr);
    }
    dst[dOff + kt] = atF32(dst, dOff + kt) + scale * acc;
  }
}

/** @param {FlopPay115Leaf} leaf @param {number} t @param {0 | 1} pSeat */
function traverseTurnBuckets(leaf, t, pSeat) {
  /** @type {0 | 1} */
  const opp = pSeat === 0 ? 1 : 0;
  const invRpt = 1 / RIVERS_PER_TURN;
  return traverseBucketTree(
    leaf.turn,
    t,
    pSeat,
    at(VALID_TURN, pSeat),
    at(H_TURN, opp),
    at(IDX_RIV[pSeat], 0),
    at(FRAC_RIV[pSeat], 0),
    (nid, nOff) => {
      for (let k = 0; k < K; k += 1) leaf.turn.uBuf[nOff + k] = 0;
      let turnSum = 0;
      for (let kt = 0; kt < K; kt += 1)
        turnSum += atF32(leaf.turn.xBuf, nOff + kt);
      if (turnSum <= 1e-18) return;
      const riv = at(leaf.rivers, nid);
      const sc = atF32(leaf.turn.tree.pot, nid) * invRpt;
      for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
        projectOppToRiver(leaf.turn.xBuf, nOff, opp, s);
        const ik = at(IDX_RIV[pSeat], s);
        const fk = at(FRAC_RIV[pSeat], s);
        const uRiv = riv
          ? traverseBucketTree(
              riv,
              t * RIVERS_PER_TURN + s,
              pSeat,
              at(VALID_RIV[pSeat], s),
              X_RIV,
              ik,
              fk,
            )
          : (evalShowdownKFlat(U_RIV, 0, X_RIV, 0, 0.5, ik, fk), U_RIV);
        pullBackRiverValue(leaf.turn.uBuf, nOff, uRiv, pSeat, s, sc);
      }
    },
  );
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
    const fi = atI32(sti, i);
    const a0 = atF32(r0, fi);
    const a1 = atF32(r1, fi);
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
  const invM1 = m1 > 1e-20 ? 1 / m1 : 0;
  const invM0 = m0 > 1e-20 ? 1 / m0 : 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const fi = atI32(sti, i);
    const raw0 = 0.5 * (atF32(p1, atI32(we, i)) + atF32(p1, atI32(ls, i)));
    const raw1 = 0.5 * (atF32(p0, atI32(we, i)) + atF32(p0, atI32(ls, i)));
    const e0 = invM1 > 0 ? raw0 * invM1 : raw1 * invM0;
    const e1 = invM0 > 0 ? raw1 * invM0 : raw0 * invM1;
    es0[fi] = atF32(es0, fi) + e0;
    es1[fi] = atF32(es1, fi) + e1;
    EQ_CNT[fi] = atU8(EQ_CNT, fi) + 1;
    const k0 = Math.min(K - 1, (e0 * K) | 0);
    const k1 = Math.min(K - 1, (e1 * K) | 0);
    b0[i] = k0;
    b1[i] = k1;
    const vi0 = atF32(v0, i);
    const vi1 = atF32(v1, i);
    h0[k0] = atF32(h0, k0) + vi0;
    h1[k1] = atF32(h1, k1) + vi1;
    c0[k0] = atF32(c0, k0) + vi0 * raw0;
    c1[k1] = atF32(c1, k1) + vi1 * raw1;
  }
  locateBucketCutoffs(
    h0,
    h1,
    c0,
    at(VALID_RIV[0], s),
    at(IDX_RIV[0], s),
    at(FRAC_RIV[0], s),
    m1,
  );
  locateBucketCutoffs(
    h1,
    h0,
    c1,
    at(VALID_RIV[1], s),
    at(IDX_RIV[1], s),
    at(FRAC_RIV[1], s),
    m0,
  );
}

/** @returns {readonly [number, number]} */
function buildTurnBuckets() {
  /** @type {[number, number]} */
  const mTurn = [0, 0];
  for (let seat = 0; seat < 2; seat += 1) {
    const hT = at(H_TURN, seat).fill(0);
    const bt = at(BT_FLOP, seat);
    const vT = at(V_TURN, seat);
    const es = at(EQ_SUM, seat);
    let m = 0;
    for (let fi = 0; fi < FLOP_COMBOS; fi += 1) {
      const cnt = atU8(EQ_CNT, fi);
      if (cnt === 0) continue;
      const kt = Math.min(K - 1, ((atF32(es, fi) / cnt) * K) | 0);
      bt[fi] = kt;
      const a = atF32(vT, fi);
      hT[kt] = atF32(hT, kt) + a;
      m += a;
    }
    mTurn[seat] = m;
    const vk = at(VALID_TURN, seat);
    for (let k = 0; k < K; k += 1) vk[k] = atF32(hT, k) > 1e-20 ? 1 : 0;
  }
  return mTurn;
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
    pm[row + kt] = 1;
    loA[kt] = kt;
    hiA[kt] = kt;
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
      const btR = at(at(BT_RIV, seat), s);
      const br = at(at(BR_RIV, seat), s);
      const vr = at(at(V_RIV, seat), s);
      for (let i = 0; i < RIVER_COMBOS; i += 1) {
        const bkt = atU8(bt, atI32(sti, i));
        btR[i] = bkt;
        const w = atF32(vr, i);
        if (w !== 0)
          pm[bkt * K + atU8(br, i)] = atF32(pm, bkt * K + atU8(br, i)) + w;
      }
      for (let kt = 0; kt < K; kt += 1) normalizePmatRow(pm, loA, hiA, kt);
    }
  }
}

/** @param {FlopPay115Leaf} leaf @param {number} t @param {0 | 1} player @param {0 | 1} opp @param {number} myMass */
function solveInnerTurn(leaf, t, player, opp, myMass) {
  U_AVG.fill(0);
  if (myMass <= 1e-18) {
    const uMe = traverseTurnBuckets(leaf, t, player);
    for (let k = 0; k < K; k += 1) U_AVG[k] = atF32(uMe, k);
    return;
  }
  let wSum = 0;
  for (let m = 1; m <= INNER_ITERS; m += 1) {
    traverseTurnBuckets(leaf, t, opp);
    const uMe = traverseTurnBuckets(leaf, t, player);
    wSum += m;
    for (let k = 0; k < K; k += 1) {
      U_AVG[k] = atF32(U_AVG, k) + m * atF32(uMe, k);
    }
  }
  for (let k = 0; k < K; k += 1) U_AVG[k] = atF32(U_AVG, k) / wSum;
}

/** @param {FlopPay115Leaf} leaf @param {number} t @param {readonly [Float32Array, Float32Array]} reaches @param {0 | 1} player @param {FlopRunoutIndex} idx @param {number} scale @param {Float32Array} out */
function evalTurnLeaf(leaf, t, reaches, player, idx, scale, out) {
  EQ_SUM[0].fill(0);
  EQ_SUM[1].fill(0);
  EQ_CNT.fill(0);
  V_TURN[0].fill(0);
  V_TURN[1].fill(0);
  for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
    gatherOneRiver(t * RIVERS_PER_TURN + s, s, reaches[0], reaches[1], idx);
  }
  const mTurn = buildTurnBuckets();
  /** @type {0 | 1} */
  const opp = player === 0 ? 1 : 0;
  const oppMass = mTurn[opp];
  if (oppMass <= 1e-18) return;
  buildTransitionMatrices(t, idx);
  CD_TURN.fill(0);
  const invRpt = 1 / RIVERS_PER_TURN;
  for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
    projectOppToRiver(at(H_TURN, opp), 0, opp, s);
    evalShowdownKFlat(
      U_RIV,
      0,
      X_RIV,
      0,
      0.5,
      at(IDX_RIV[player], s),
      at(FRAC_RIV[player], s),
    );
    pullBackRiverValue(CD_TURN, 0, U_RIV, player, s, invRpt);
  }
  solveInnerTurn(leaf, t, player, opp, mTurn[player]);
  const vkMe = at(VALID_TURN, player);
  for (let k = 0; k < K; k += 1) {
    PREMIUM[k] =
      atU8(vkMe, k) !== 0 ? (atF32(U_AVG, k) - atF32(CD_TURN, k)) / oppMass : 0;
  }
  for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
    showdownOneRiver(
      t * RIVERS_PER_TURN + s,
      reaches[opp],
      idx,
      scale,
      out,
      PREMIUM,
      at(BT_RIV[player], s),
    );
  }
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

  /** @type {TwoWayShowdownEvaluator} */
  const evalShowdown = (out, reaches, player, cMin, node) => {
    const opp = player === 0 ? 1 : 0;
    const oppR = reaches[opp];
    let oppTot = 0;
    for (let i = 0; i < FLOP_COMBOS; i += 1) oppTot += atF32(oppR, i);
    if (oppTot <= 1e-18) {
      out.fill(0, 0, FLOP_COMBOS);
      return;
    }
    if (!leafByNode.has(node)) {
      const spr = node.effRemRatio / (1 + 2 * cMin);
      leafByNode.set(node, spr > 1e-5 ? createFlopPay115Leaf(spr) : undefined);
    }
    const leaf = leafByNode.get(node);
    const pot = 1 + 2 * cMin;
    evalTwoWayFold(out, oppR, 0.5, combos);
    const scale =
      (pot * (FLOP_LIVE_CARDS / sampled.length) * FLOP_BOARD_SCALE) /
      TURN_CHANCE_DENOM;
    for (let i = 0; i < sampled.length; i += 1) {
      const t = atI32(sampled, i);
      if (leaf) evalTurnLeaf(leaf, t, reaches, player, idx, scale, out);
      else {
        for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
          showdownOneRiver(t * RIVERS_PER_TURN + s, oppR, idx, scale, out);
        }
      }
    }
    applyPreSummedCv(out, oppR, opp, pot, cv);
  };

  return {
    iters: 64,
    warmup: 16,
    players: RIVER_PLAYERS_HU,
    onIter: (t) => {
      sampled = at(batches, (t - 1) % batches.length);
      prepareBatchDeltaCv(cv, sampled);
    },
    evalLeaf: (node, reaches, player, out) => {
      dispatchTwoWayTerminal(out, node, reaches, player, combos, evalShowdown);
    },
  };
}
