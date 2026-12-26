import {
  BUCKET_K as K,
  createBucketTree,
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
 */

const SAMPLED_TURNS = 5;
const INNER_ITERS = 4;
const FLOP_BOARD_SCALE = TURN_LIVE_CARDS / RIVERS_PER_TURN / RIVER_CHANCE_DENOM;

/** @template T @param {() => T} make @returns {readonly [T, T]} */
const pair = (make) => [make(), make()];

const U_AVG = new Float32Array(K);
const PREMIUM = new Float32Array(K);
const P_BUF = pair(() => new Float32Array(RIVER_COMBOS + 1));
const H_TURN = pair(() => new Float32Array(K));
const CUT_TURN = pair(() => new Float32Array(K));
const VALID_TURN = pair(() => new Uint8Array(K));
const IDX_TURN = pair(() => new Int32Array(K));
const FRAC_TURN = pair(() => new Float32Array(K));
const BT_FLOP = pair(() => new Uint8Array(FLOP_COMBOS));
const EQ_SUM = pair(() => new Float32Array(FLOP_COMBOS));
const V_TURN = pair(() => new Float32Array(FLOP_COMBOS));
const EQ_CNT = new Uint8Array(FLOP_COMBOS);
const BT_RIV = new Uint8Array(RIVER_COMBOS);

/** @param {number} bid @param {Float32Array} r0 @param {Float32Array} r1 @param {FlopRunoutIndex} idx */
function accumulateRiverEquity(bid, r0, r1, idx) {
  const sti = at(idx.sortedIdx, bid);
  const we = at(idx.winEnd, bid);
  const ls = at(idx.loseStart, bid);
  const [p0, p1] = P_BUF;
  let m0 = 0;
  let m1 = 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const fi = atI32(sti, i);
    const [a0, a1] = [atF32(r0, fi), atF32(r1, fi)];
    p0[i + 1] = m0 += a0;
    p1[i + 1] = m1 += a1;
    V_TURN[0][fi] = a0;
    V_TURN[1][fi] = a1;
  }
  const invM1 = m1 > 1e-20 ? 1 / m1 : 0;
  const invM0 = m0 > 1e-20 ? 1 / m0 : 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const fi = atI32(sti, i);
    const raw0 = 0.5 * (atF32(p1, atI32(we, i)) + atF32(p1, atI32(ls, i)));
    const raw1 = 0.5 * (atF32(p0, atI32(we, i)) + atF32(p0, atI32(ls, i)));
    EQ_SUM[0][fi] =
      atF32(EQ_SUM[0], fi) + (invM1 > 0 ? raw0 * invM1 : raw1 * invM0);
    EQ_SUM[1][fi] =
      atF32(EQ_SUM[1], fi) + (invM0 > 0 ? raw1 * invM0 : raw0 * invM1);
    EQ_CNT[fi] = atU8(EQ_CNT, fi) + 1;
  }
}

/** @returns {readonly [number, number]} */
function buildTurnBuckets() {
  /** @type {[number, number]} */
  const mTurn = [0, 0];
  for (let seat = 0; seat < 2; seat += 1) {
    const hT = at(H_TURN, seat).fill(0);
    const ck = at(CUT_TURN, seat).fill(0);
    const bt = at(BT_FLOP, seat);
    const vT = at(V_TURN, seat);
    const es = at(EQ_SUM, seat);
    for (let fi = 0; fi < FLOP_COMBOS; fi += 1) {
      const cnt = atU8(EQ_CNT, fi);
      if (cnt === 0) continue;
      const eq = atF32(es, fi) / cnt;
      const kt = Math.min(K - 1, (eq * K) | 0);
      bt[fi] = kt;
      const a = atF32(vT, fi);
      hT[kt] = atF32(hT, kt) + a;
      ck[kt] = atF32(ck, kt) + a * eq;
      mTurn[seat] = at(mTurn, seat) + a;
    }
  }
  for (let seat = 0; seat < 2; seat += 1) {
    const oppMass = at(mTurn, 1 - seat);
    const ck = at(CUT_TURN, seat);
    for (let k = 0; k < K; k += 1) ck[k] = atF32(ck, k) * oppMass;
    locateBucketCutoffs(
      at(H_TURN, seat),
      at(H_TURN, 1 - seat),
      ck,
      at(VALID_TURN, seat),
      at(IDX_TURN, seat),
      at(FRAC_TURN, seat),
      oppMass,
    );
  }
  return mTurn;
}

/** @param {BucketTreeState} leaf @param {number} t @param {0 | 1} player @param {0 | 1} opp @param {number} myMass */
function solveInnerTurn(leaf, t, player, opp, myMass) {
  const run = (/** @type {0 | 1} */ s) =>
    traverseBucketTree(
      leaf,
      t,
      s,
      VALID_TURN[s],
      H_TURN[s === 0 ? 1 : 0],
      IDX_TURN[s],
      FRAC_TURN[s],
    );
  U_AVG.fill(0);
  if (myMass <= 1e-18) {
    const uMe = run(player);
    for (let k = 0; k < K; k += 1) U_AVG[k] = atF32(uMe, k);
    return;
  }
  let wSum = 0;
  for (let m = 1; m <= INNER_ITERS; m += 1) {
    run(opp);
    const uMe = run(player);
    wSum += m;
    for (let k = 0; k < K; k += 1)
      U_AVG[k] = atF32(U_AVG, k) + m * atF32(uMe, k);
  }
  for (let k = 0; k < K; k += 1) U_AVG[k] = atF32(U_AVG, k) / wSum;
}

/** @param {BucketTreeState} leaf @param {number} t @param {readonly [Float32Array, Float32Array]} reaches @param {0 | 1} player @param {FlopRunoutIndex} idx @param {number} scale @param {Float32Array} out */
function evalTurnLeaf(leaf, t, reaches, player, idx, scale, out) {
  for (const buf of [EQ_SUM[0], EQ_SUM[1], EQ_CNT, V_TURN[0], V_TURN[1]])
    buf.fill(0);
  for (let s = 0; s < RIVERS_PER_TURN; s += 1)
    accumulateRiverEquity(t * RIVERS_PER_TURN + s, reaches[0], reaches[1], idx);
  const mTurn = buildTurnBuckets();
  /** @type {0 | 1} */
  const opp = player === 0 ? 1 : 0;
  const oppMass = mTurn[opp];
  if (oppMass <= 1e-18) return;
  solveInnerTurn(leaf, t, player, opp, mTurn[player]);
  for (let k = 0; k < K; k += 1) {
    const num = atF32(U_AVG, k) - (atF32(CUT_TURN[player], k) - 0.5 * oppMass);
    PREMIUM[k] = atU8(VALID_TURN[player], k) !== 0 ? num / oppMass : 0;
  }
  for (let s = 0; s < RIVERS_PER_TURN; s += 1) {
    const bid = t * RIVERS_PER_TURN + s;
    const sti = at(idx.sortedIdx, bid);
    for (let i = 0; i < RIVER_COMBOS; i += 1)
      BT_RIV[i] = atU8(BT_FLOP[player], atI32(sti, i));
    showdownOneRiver(bid, reaches[opp], idx, scale, out, PREMIUM, BT_RIV);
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
  /** @type {Map<Extract<ShowdownNode, { arity: 2 }>, BucketTreeState | undefined>} */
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
      leafByNode.set(
        node,
        spr > 1e-5 ? createBucketTree(spr, FLOP_LIVE_CARDS) : undefined,
      );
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
      else
        for (let s = 0; s < RIVERS_PER_TURN; s += 1)
          showdownOneRiver(t * RIVERS_PER_TURN + s, oppR, idx, scale, out);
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
