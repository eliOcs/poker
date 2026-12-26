import { RIVER_COMBOS, TURN_COMBOS } from "./river-ranges.js";
import { dispatchTwoWayTerminal, evalTwoWayFold } from "./river-terminals.js";
import { RIVER_PLAYERS_HU } from "./river-tree.js";
import {
  SAMPLED_RIVERS,
  applyPreSummedCv,
  buildStratifiedBatches,
  buildTurnRiverCv,
  prepareBatchDeltaCv,
} from "./turn-river-cv.js";
import {
  RIVER_CHANCE_DENOM,
  TURN_LIVE_CARDS,
  buildCompactRiverTree,
  buildTurnRiverIndex,
  showdownOneRiver,
} from "./turn-river-index.js";
import { at, atF32, atI32, atU8 } from "./at.js";

/**
 * @typedef {import("./river-search.js").DcfrOptions} DcfrOptions
 * @typedef {import("./river-terminals.js").ComboPairs} ComboPairs
 * @typedef {import("./river-terminals.js").TwoWayShowdownEvaluator} TwoWayShowdownEvaluator
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {import("./turn-river-index.js").CompactRiverNode} CompactRiverNode
 * @typedef {import("./turn-river-index.js").CompactRiverTree} CompactRiverTree
 * @typedef {import("./turn-river-index.js").FourCardBoard} FourCardBoard
 * @typedef {import("./turn-river-index.js").TurnRiverIndex} TurnRiverIndex
 * @typedef {{ tree: CompactRiverTree, regrets: Float32Array, ticks: Int32Array, xOpp: Float32Array[], strat: Array<Float32Array | undefined>, u: Float32Array[] }} Pay115LeafState
 */

const K = 16;
const INNER_ITERS = 6;
const FLT_MIN = 1.17549435e-38;
const PRE_K = new Float32Array(K + 1);
const PREMIUM = new Float32Array(K);
const U_AVG = new Float32Array(K);
/** @type {readonly [Float32Array, Float32Array]} */
const PRE = [
  new Float32Array(RIVER_COMBOS + 1),
  new Float32Array(RIVER_COMBOS + 1),
];
/** @type {readonly [Uint8Array, Uint8Array]} */
const BKT = [new Uint8Array(RIVER_COMBOS), new Uint8Array(RIVER_COMBOS)];
/** @type {readonly [Float32Array, Float32Array]} */
const VAL = [new Float32Array(RIVER_COMBOS), new Float32Array(RIVER_COMBOS)];
/** @type {readonly [Float32Array, Float32Array]} */
const HIST = [new Float32Array(K), new Float32Array(K)];
/** @type {readonly [Float32Array, Float32Array]} */
const CUT = [new Float32Array(K), new Float32Array(K)];
/** @type {readonly [Uint8Array, Uint8Array]} */
const VALID_K = [new Uint8Array(K), new Uint8Array(K)];
/** @type {readonly [Int32Array, Int32Array]} */
const IDX_K = [new Int32Array(K), new Int32Array(K)];
/** @type {readonly [Float32Array, Float32Array]} */
const FRAC_K = [new Float32Array(K), new Float32Array(K)];

/** @param {number} spr @returns {Pay115LeafState} */
function createPay115Leaf(spr) {
  const tree = buildCompactRiverTree(spr);
  const n = tree.nodes.length;
  return {
    tree,
    regrets: new Float32Array(TURN_LIVE_CARDS * tree.totalRows * K),
    ticks: new Int32Array(TURN_LIVE_CARDS * 2),
    xOpp: Array.from({ length: n }, () => new Float32Array(K)),
    strat: tree.nodes.map((nd) =>
      nd.kind === "decision"
        ? new Float32Array(nd.children.length * K)
        : undefined,
    ),
    u: Array.from({ length: n }, () => new Float32Array(K)),
  };
}

/** @param {readonly [Float32Array, Float32Array]} reaches @param {Int32Array} sti @returns {readonly [number, number]} */
function gatherRiver(reaches, sti) {
  const [v0, v1] = VAL;
  const [p0, p1] = PRE;
  let m0 = 0;
  let m1 = 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const ti = atI32(sti, i);
    const a0 = atF32(reaches[0], ti);
    const a1 = atF32(reaches[1], ti);
    v0[i] = a0;
    v1[i] = a1;
    p0[i + 1] = m0 += a0;
    p1[i + 1] = m1 += a1;
  }
  return [m0, m1];
}

/** @param {0 | 1} seat @param {readonly [number, number]} mass @param {Int32Array} we @param {Int32Array} ls */
function assignSeatBuckets(seat, mass, we, ls) {
  const opp = seat === 0 ? 1 : 0;
  const srcP = mass[opp] > 1e-20 ? PRE[opp] : PRE[seat];
  const denom = mass[opp] > 1e-20 ? mass[opp] : mass[seat];
  const scale = denom > 1e-20 ? (0.5 * K) / denom : 0;
  const h = HIST[seat].fill(0);
  const b = BKT[seat];
  const v = VAL[seat];
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const k = Math.min(
      K - 1,
      ((atF32(srcP, atI32(we, i)) + atF32(srcP, atI32(ls, i))) * scale) | 0,
    );
    b[i] = k;
    h[k] = atF32(h, k) + atF32(v, i);
  }
}

/** @param {0 | 1} seat @param {number} oppMass */
function locateCutoffs(seat, oppMass) {
  const ckArr = CUT[seat];
  const meH = HIST[seat];
  const oppP = HIST[seat === 0 ? 1 : 0];
  const vk = VALID_K[seat];
  const ik = IDX_K[seat];
  const fk = FRAC_K[seat];
  let j = 0;
  let lower = 0;
  for (let k = 0; k < K; k += 1) {
    const mh = atF32(meH, k);
    const ck = mh > 1e-20 ? atF32(ckArr, k) / mh : ((k + 0.5) * oppMass) / K;
    vk[k] = mh > 1e-20 ? 1 : 0;
    ckArr[k] = ck;
    while (j + 1 < K && lower + atF32(oppP, j) <= ck) lower += atF32(oppP, j++);
    ik[k] = j;
    const pj = atF32(oppP, j);
    fk[k] = pj > 0 ? Math.min(1, Math.max(0, (ck - lower) / pj)) : 0;
  }
}

/** @param {0 | 1} seat @param {number} oppMass @param {Int32Array} we @param {Int32Array} ls */
function buildCutoffs(seat, oppMass, we, ls) {
  const meV = VAL[seat];
  const meB = BKT[seat];
  const oppP = PRE[seat === 0 ? 1 : 0];
  const ckArr = CUT[seat].fill(0);
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const mv = atF32(meV, i);
    if (mv === 0) continue;
    const b = atU8(meB, i);
    const eq = 0.5 * (atF32(oppP, atI32(we, i)) + atF32(oppP, atI32(ls, i)));
    ckArr[b] = atF32(ckArr, b) + mv * eq;
  }
  locateCutoffs(seat, oppMass);
}

/** @param {Float32Array} regrets @param {number} off @param {number} numAct @param {Float32Array} out */
function regretMatchBuckets(regrets, off, numAct, out) {
  const unif = 1 / numAct;
  for (let k = 0; k < K; k += 1) {
    let sum = 0;
    for (let a = 0; a < numAct; a += 1) {
      const rv = atF32(regrets, off + a * K + k);
      if (rv > 0) sum += rv;
    }
    const inv = sum > FLT_MIN ? 1 / sum : 0;
    for (let a = 0; a < numAct; a += 1) {
      const rv = atF32(regrets, off + a * K + k);
      out[a * K + k] = inv > 0 ? (rv > 0 ? rv * inv : 0) : unif;
    }
  }
}

/** @param {Float32Array[]} xOpp @param {CompactRiverNode} nd @param {Float32Array} xi @param {Float32Array} s @param {boolean} own */
function propagateReach(xOpp, nd, xi, s, own) {
  for (let a = 0; a < nd.children.length; a += 1) {
    const xc = at(xOpp, at(nd.children, a));
    if (own) xc.set(xi);
    else
      for (let k = 0; k < K; k += 1) xc[k] = atF32(xi, k) * atF32(s, a * K + k);
  }
}

/** @param {Float32Array} dst @param {Float32Array} xi @param {number} stake @param {Int32Array} ik @param {Float32Array} fk */
function evalShowdownK(dst, xi, stake, ik, fk) {
  let acc = 0;
  for (let k = 0; k < K; k += 1) PRE_K[k + 1] = acc += atF32(xi, k);
  const pot2 = 2 * stake;
  const stTot = stake * acc;
  for (let k = 0; k < K; k += 1) {
    const j = atI32(ik, k);
    dst[k] = pot2 * (atF32(PRE_K, j) + atF32(fk, k) * atF32(xi, j)) - stTot;
  }
}

/** @param {Pay115LeafState} leaf @param {number} rBase @param {0 | 1} pSeat */
function forwardBuckets(leaf, rBase, pSeat) {
  const { nodes, rowOff } = leaf.tree;
  const ik = IDX_K[pSeat];
  const fk = FRAC_K[pSeat];
  at(leaf.xOpp, 0).set(HIST[pSeat === 0 ? 1 : 0]);
  for (let nid = 0; nid < nodes.length; nid += 1) {
    const nd = at(nodes, nid);
    const xi = at(leaf.xOpp, nid);
    if (nd.kind === "decision") {
      const s = /** @type {Float32Array} */ (at(leaf.strat, nid));
      const off = rBase + atI32(rowOff, nid) * K;
      regretMatchBuckets(leaf.regrets, off, nd.children.length, s);
      propagateReach(leaf.xOpp, nd, xi, s, nd.actor === pSeat);
    } else if (nd.kind === "showdown") {
      evalShowdownK(at(leaf.u, nid), xi, nd.stake, ik, fk);
    } else {
      let tot = 0;
      for (let k = 0; k < K; k += 1) tot += atF32(xi, k);
      at(leaf.u, nid).fill((nd.actor === pSeat ? nd.stake : -nd.stake) * tot);
    }
  }
}

/** @param {Pay115LeafState} leaf @param {CompactRiverNode} nd @param {number} nid @param {number} off @param {number} dp @param {number} dn @param {Uint8Array} vk */
function updateOwnNode(leaf, nd, nid, off, dp, dn, vk) {
  const un = at(leaf.u, nid);
  const s = /** @type {Float32Array} */ (at(leaf.strat, nid));
  for (let a = 0; a < nd.children.length; a += 1) {
    const uc = at(leaf.u, at(nd.children, a));
    for (let k = 0; k < K; k += 1)
      un[k] = atF32(un, k) + atF32(s, a * K + k) * atF32(uc, k);
  }
  for (let a = 0; a < nd.children.length; a += 1) {
    const uc = at(leaf.u, at(nd.children, a));
    for (let k = 0; k < K; k += 1) {
      if (atU8(vk, k) === 0) continue;
      const prev = atF32(leaf.regrets, off + a * K + k);
      const disc = prev > 0 ? dp : dn;
      leaf.regrets[off + a * K + k] = prev * disc + atF32(uc, k) - atF32(un, k);
    }
  }
}

/** @param {Pay115LeafState} leaf @param {number} rBase @param {number} r @param {0 | 1} pSeat */
function traverseBuckets(leaf, rBase, r, pSeat) {
  const tick = atI32(leaf.ticks, r * 2 + pSeat) + 1;
  leaf.ticks[r * 2 + pSeat] = tick;
  const t15 = tick * Math.sqrt(tick);
  const tb = Math.pow(tick, 0.25);
  const dp = t15 / (t15 + 1);
  const dn = tb / (tb + 1);
  forwardBuckets(leaf, rBase, pSeat);
  const { nodes, rowOff } = leaf.tree;
  const vk = VALID_K[pSeat];
  for (let nid = nodes.length - 1; nid >= 0; nid -= 1) {
    const nd = at(nodes, nid);
    if (nd.kind !== "decision") continue;
    const un = at(leaf.u, nid).fill(0);
    if (nd.actor === pSeat) {
      updateOwnNode(leaf, nd, nid, rBase + atI32(rowOff, nid) * K, dp, dn, vk);
    } else {
      for (const cid of nd.children) {
        const uc = at(leaf.u, cid);
        for (let k = 0; k < K; k += 1) un[k] = atF32(un, k) + atF32(uc, k);
      }
    }
  }
  return at(leaf.u, 0);
}

/** @param {Pay115LeafState} leaf @param {number} r @param {readonly [Float32Array, Float32Array]} reaches @param {0 | 1} player @param {TurnRiverIndex} idx @param {number} scale @param {Float32Array} out */
function evalOneRiverLeaf(leaf, r, reaches, player, idx, scale, out) {
  const mass = gatherRiver(reaches, at(idx.sortedTurnIdx, r));
  /** @type {0 | 1} */
  const opp = player === 0 ? 1 : 0;
  const oppMass = mass[opp];
  if (oppMass <= 1e-18) return;
  const we = at(idx.winEnd, r);
  const ls = at(idx.loseStart, r);
  assignSeatBuckets(0, mass, we, ls);
  assignSeatBuckets(1, mass, we, ls);
  buildCutoffs(0, mass[1], we, ls);
  buildCutoffs(1, mass[0], we, ls);
  const rBase = r * leaf.tree.totalRows * K;
  if (mass[player] > 1e-18) {
    U_AVG.fill(0);
    let wSum = 0;
    for (let m = 1; m <= INNER_ITERS; m += 1) {
      traverseBuckets(leaf, rBase, r, opp);
      const uMe = traverseBuckets(leaf, rBase, r, player);
      wSum += m;
      for (let k = 0; k < K; k += 1)
        U_AVG[k] = atF32(U_AVG, k) + m * atF32(uMe, k);
    }
    for (let k = 0; k < K; k += 1) U_AVG[k] = atF32(U_AVG, k) / wSum;
  } else {
    U_AVG.set(traverseBuckets(leaf, rBase, r, player));
  }
  const cutMe = CUT[player];
  for (let k = 0; k < K; k += 1) {
    PREMIUM[k] =
      (atF32(U_AVG, k) - (atF32(cutMe, k) - 0.5 * oppMass)) / oppMass;
  }
  showdownOneRiver(r, reaches[opp], idx, scale, out, PREMIUM, BKT[player]);
}

/** @param {FourCardBoard} board4 @param {readonly [Float32Array, Float32Array]} roots @param {ComboPairs} combos @returns {DcfrOptions} */
export function turnRiverPay115Options(board4, roots, combos) {
  const idx = buildTurnRiverIndex(board4);
  const cv = buildTurnRiverCv(idx, roots, combos);
  const batches = buildStratifiedBatches(idx.riverOrder);
  /** @type {Map<Extract<ShowdownNode, { arity: 2 }>, Pay115LeafState | undefined>} */
  const leafByNode = new Map();
  let sampled = at(batches, 0);
  prepareBatchDeltaCv(cv, sampled);
  const scaleBase = TURN_LIVE_CARDS / SAMPLED_RIVERS / RIVER_CHANCE_DENOM;

  /** @type {TwoWayShowdownEvaluator} */
  const evalShowdown = (out, reaches, player, cMin, node) => {
    const opp = player === 0 ? 1 : 0;
    const oppR = reaches[opp];
    let oppTot = 0;
    for (let i = 0; i < TURN_COMBOS; i += 1) oppTot += atF32(oppR, i);
    if (oppTot <= 1e-18) {
      out.fill(0, 0, TURN_COMBOS);
      return;
    }
    if (!leafByNode.has(node)) {
      const spr = node.effRemRatio / (1 + 2 * cMin);
      leafByNode.set(node, spr > 1e-5 ? createPay115Leaf(spr) : undefined);
    }
    const leaf = leafByNode.get(node);
    const pot = 1 + 2 * cMin;
    evalTwoWayFold(out, oppR, 0.5, combos);
    const scale = pot * scaleBase;
    for (let s = 0; s < SAMPLED_RIVERS; s += 1) {
      const r = atI32(sampled, s);
      if (leaf) evalOneRiverLeaf(leaf, r, reaches, player, idx, scale, out);
      else showdownOneRiver(r, oppR, idx, scale, out);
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
