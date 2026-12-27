import { at, atF32, atI32 } from "./at.js";

/**
 * @typedef {{
 *   nNodes: number,
 *   kind: Uint8Array,
 *   actor: Int8Array,
 *   stake: Float32Array,
 *   pot: Float32Array,
 *   remSpr: Float32Array,
 *   childOff: Int32Array,
 *   childCnt: Uint8Array,
 *   children: Int32Array,
 *   rowOff: Int32Array,
 *   totalRows: number,
 * }} FlatStreetTree
 * @typedef {{
 *   tree: FlatStreetTree,
 *   regs: Float32Array,
 *   ticks: Int32Array,
 *   xBuf: Float32Array,
 *   xBuf1: Float32Array,
 *   uBuf: Float32Array,
 *   uBuf1: Float32Array,
 *   sBuf: Float32Array,
 * }} BucketTreeState
 */

export const BUCKET_K = 16;
const KIND_DEC = 0;
export const KIND_SD = 1;
const KIND_FOLD = 2;
const FLT_MIN = 1.17549435e-38;
const RIVER_BETS = [0.5, 1.0];
const RIVER_RAISES = [1.0];
const DEFAULT_MAX_OVERBET = 3;
const MAX_TICKS = 4096;

const DP_LUT = new Float64Array(MAX_TICKS);
const DN_LUT = new Float64Array(MAX_TICKS);
for (let t = 1; t < MAX_TICKS; t += 1) {
  const t15 = t * Math.sqrt(t);
  DP_LUT[t] = t15 / (t15 + 1);
  const t25 = Math.sqrt(Math.sqrt(t));
  DN_LUT[t] = t25 / (t25 + 1);
}

const PRE_K = new Float32Array(BUCKET_K + 1);

/** @param {number} spr @param {number} baseC @param {number} pot @param {readonly number[]} fracs @param {number} maxOverbet */
function collectTargets(spr, baseC, pot, fracs, maxOverbet) {
  const cap = Math.min(spr, baseC + maxOverbet * pot);
  const maxExtra = cap - baseC;
  /** @type {number[]} */
  const targets = [];
  for (const f of fracs) {
    if (f * pot < 0.85 * maxExtra) targets.push(baseC + f * pot);
  }
  targets.push(cap);
  return targets;
}

/** @param {number} spr @param {number} c0 @param {number} c1 @param {number} myC @param {number} oppC @param {number} nRaises @param {boolean} facedBet @param {readonly number[]} bets @param {readonly number[]} raises @param {number} maxRaises @param {number} maxOverbet */
function nextTargets(
  spr,
  c0,
  c1,
  myC,
  oppC,
  nRaises,
  facedBet,
  bets,
  raises,
  maxRaises,
  maxOverbet,
) {
  if (!facedBet) return collectTargets(spr, myC, 1 + c0 + c1, bets, maxOverbet);
  return oppC < spr - 1e-6 && nRaises < maxRaises
    ? collectTargets(spr, oppC, 1 + 2 * oppC, raises, maxOverbet)
    : [];
}

/** @param {Array<{ kind: number, actor: number, stake: number, pot: number, remSpr: number, children: number[] }>} nodes @returns {FlatStreetTree} */
function flattenStreetNodes(nodes) {
  const nNodes = nodes.length;
  const kind = new Uint8Array(nNodes);
  const actor = new Int8Array(nNodes);
  const stake = new Float32Array(nNodes);
  const pot = new Float32Array(nNodes);
  const remSpr = new Float32Array(nNodes);
  const childOff = new Int32Array(nNodes);
  const childCnt = new Uint8Array(nNodes);
  const rowOff = new Int32Array(nNodes);
  /** @type {number[]} */
  const children = [];
  let totalRows = 0;
  for (let i = 0; i < nNodes; i += 1) {
    const nd = at(nodes, i);
    kind[i] = nd.kind;
    actor[i] = nd.actor;
    stake[i] = nd.stake;
    pot[i] = nd.pot;
    remSpr[i] = nd.remSpr;
    childOff[i] = children.length;
    childCnt[i] = nd.children.length;
    for (const c of nd.children) children.push(c);
    if (nd.kind === KIND_DEC) {
      rowOff[i] = totalRows;
      totalRows += nd.children.length;
    }
  }
  return {
    nNodes,
    kind,
    actor,
    stake,
    pot,
    remSpr,
    childOff,
    childCnt,
    children: new Int32Array(children),
    rowOff,
    totalRows,
  };
}

/** @param {number} spr @param {readonly number[]} bets @param {readonly number[]} raises @param {number} maxRaises @param {number} maxOverbet @returns {FlatStreetTree} */
function buildCompactStreetTree(spr, bets, raises, maxRaises, maxOverbet) {
  /** @type {Array<{ kind: number, actor: number, stake: number, pot: number, remSpr: number, children: number[] }>} */
  const nodes = [];
  /** @param {{ kind: number, actor: number, stake: number, pot: number, remSpr: number, children: number[] }} n */
  const push = (n) => nodes.push(n) - 1;
  /** @param {number} c */
  const sd = (c) => {
    const pot = 1 + 2 * c;
    return push({
      kind: KIND_SD,
      actor: -1,
      stake: 0.5 + c,
      pot,
      remSpr: Math.max(spr - c, 0) / pot,
      children: [],
    });
  };
  /** @param {0 | 1} actor @param {number} c0 @param {number} c1 @param {number} nRaises @param {boolean} facedBet @param {boolean} actedOnce @returns {number} */
  function build(actor, c0, c1, nRaises, facedBet, actedOnce) {
    const id = push({
      kind: KIND_DEC,
      actor,
      stake: 0,
      pot: 0,
      remSpr: 0,
      children: [],
    });
    /** @type {0 | 1} */
    const opp = actor === 0 ? 1 : 0;
    const myC = actor === 0 ? c0 : c1;
    const oppC = actor === 0 ? c1 : c0;
    const kids = facedBet
      ? [
          push({
            kind: KIND_FOLD,
            actor: opp,
            stake: 0.5 + myC,
            pot: 0,
            remSpr: 0,
            children: [],
          }),
          sd(oppC),
        ]
      : [actedOnce ? sd(c0) : build(opp, c0, c1, nRaises, false, true)];
    for (const nc of nextTargets(
      spr,
      c0,
      c1,
      myC,
      oppC,
      nRaises,
      facedBet,
      bets,
      raises,
      maxRaises,
      maxOverbet,
    )) {
      kids.push(
        build(
          opp,
          actor === 0 ? nc : c0,
          actor === 1 ? nc : c1,
          nRaises + 1,
          true,
          true,
        ),
      );
    }
    at(nodes, id).children = kids;
    return id;
  }
  build(0, 0, 0, 0, false, false);
  return flattenStreetNodes(nodes);
}

/** @param {number} spr @param {number} numBoards @param {readonly number[]} [bets] @param {readonly number[]} [raises] @param {number} [maxRaises] @param {number} [maxOverbet] @returns {BucketTreeState} */
export function createBucketTree(
  spr,
  numBoards,
  bets = RIVER_BETS,
  raises = RIVER_RAISES,
  maxRaises = 2,
  maxOverbet = DEFAULT_MAX_OVERBET,
) {
  const tree = buildCompactStreetTree(spr, bets, raises, maxRaises, maxOverbet);
  return {
    tree,
    regs: new Float32Array(numBoards * tree.totalRows * BUCKET_K),
    ticks: new Int32Array(numBoards * 2),
    xBuf: new Float32Array(tree.nNodes * BUCKET_K),
    xBuf1: new Float32Array(tree.nNodes * BUCKET_K),
    uBuf: new Float32Array(tree.nNodes * BUCKET_K),
    uBuf1: new Float32Array(tree.nNodes * BUCKET_K),
    sBuf: new Float32Array(tree.totalRows * BUCKET_K),
  };
}

/** @param {Float32Array} meH @param {Float32Array} oppP @param {Float32Array} ckArr @param {Uint8Array} vk @param {Int32Array} ik @param {Float32Array} fk @param {number} oppMass */
export function locateBucketCutoffs(meH, oppP, ckArr, vk, ik, fk, oppMass) {
  let j = 0;
  let lower = 0;
  const step = oppMass / BUCKET_K;
  for (let k = 0; k < BUCKET_K; k += 1) {
    const mh = atF32(meH, k);
    const ck = mh > 1e-20 ? atF32(ckArr, k) / mh : (k + 0.5) * step;
    vk[k] = mh > 1e-20 ? 1 : 0;
    ckArr[k] = ck;
    while (j + 1 < BUCKET_K && lower + atF32(oppP, j) <= ck)
      lower += atF32(oppP, j++);
    ik[k] = j;
    const pj = atF32(oppP, j);
    fk[k] = pj > 0 ? Math.min(1, Math.max(0, (ck - lower) / pj)) : 0;
  }
}

/** @param {Float32Array} uBuf @param {number} uOff @param {Float32Array} xBuf @param {number} xOff @param {number} stake @param {Int32Array} ik @param {Float32Array} fk */
export function evalShowdownKFlat(uBuf, uOff, xBuf, xOff, stake, ik, fk) {
  let acc = 0;
  for (let k = 0; k < BUCKET_K; k += 1) {
    PRE_K[k + 1] = acc += /** @type {number} */ (xBuf[xOff + k]);
  }
  const pot2 = 2 * stake;
  const stTot = stake * acc;
  for (let k = 0; k < BUCKET_K; k += 1) {
    const j = /** @type {number} */ (ik[k]);
    const pre = /** @type {number} */ (PRE_K[j]);
    const frac = /** @type {number} */ (fk[k]);
    const xj = /** @type {number} */ (xBuf[xOff + j]);
    uBuf[uOff + k] = pot2 * (pre + frac * xj) - stTot;
  }
}

/** @param {Float32Array} uBuf @param {number} nOff @param {Float32Array} xBuf @param {number} signedStake */
function evalFoldKFlat(uBuf, nOff, xBuf, signedStake) {
  let tot = 0;
  for (let k = 0; k < BUCKET_K; k += 1) {
    tot += /** @type {number} */ (xBuf[nOff + k]);
  }
  const val = signedStake * tot;
  for (let k = 0; k < BUCKET_K; k += 1) uBuf[nOff + k] = val;
}

/** @param {Float32Array} regs @param {number} regOff @param {number} numAct @param {Float32Array} sBuf @param {number} sBase */
function regretMatchFlat(regs, regOff, numAct, sBuf, sBase) {
  const unif = 1 / numAct;
  for (let k = 0; k < BUCKET_K; k += 1) {
    let sum = 0;
    for (let a = 0; a < numAct; a += 1) {
      const rv = /** @type {number} */ (regs[regOff + a * BUCKET_K + k]);
      if (rv > 0) sum += rv;
    }
    const inv = sum > FLT_MIN ? 1 / sum : 0;
    for (let a = 0; a < numAct; a += 1) {
      const rv = /** @type {number} */ (regs[regOff + a * BUCKET_K + k]);
      sBuf[sBase + a * BUCKET_K + k] = inv > 0 ? (rv > 0 ? rv * inv : 0) : unif;
    }
  }
}

/** @param {Float32Array} xBuf @param {number} nOff @param {Float32Array} sBuf @param {number} sBase @param {Int32Array} kids @param {number} co @param {number} numAct @param {boolean} own */
function propagateReachFlat(xBuf, nOff, sBuf, sBase, kids, co, numAct, own) {
  for (let a = 0; a < numAct; a += 1) {
    const dst = /** @type {number} */ (kids[co + a]) * BUCKET_K;
    const aOff = sBase + a * BUCKET_K;
    for (let k = 0; k < BUCKET_K; k += 1) {
      const x = /** @type {number} */ (xBuf[nOff + k]);
      xBuf[dst + k] = own ? x : x * /** @type {number} */ (sBuf[aOff + k]);
    }
  }
}

/** @param {BucketTreeState} st @param {number} base @param {0 | 1} pSeat @param {Float32Array} oppRoot @param {Int32Array} ik @param {Float32Array} fk */
function forwardBucketTree(st, base, pSeat, oppRoot, ik, fk) {
  const { nNodes, kind, actor, stake, childOff, childCnt, children, rowOff } =
    st.tree;
  for (let k = 0; k < BUCKET_K; k += 1)
    st.xBuf[k] = /** @type {number} */ (oppRoot[k]);
  for (let nid = 0; nid < nNodes; nid += 1) {
    const kd = /** @type {number} */ (kind[nid]);
    const nOff = nid * BUCKET_K;
    if (kd === KIND_DEC) {
      const sBase = /** @type {number} */ (rowOff[nid]) * BUCKET_K;
      const numAct = /** @type {number} */ (childCnt[nid]);
      regretMatchFlat(st.regs, base + sBase, numAct, st.sBuf, sBase);
      propagateReachFlat(
        st.xBuf,
        nOff,
        st.sBuf,
        sBase,
        children,
        /** @type {number} */ (childOff[nid]),
        numAct,
        actor[nid] === pSeat,
      );
    } else if (kd === KIND_SD) {
      evalShowdownKFlat(
        st.uBuf,
        nOff,
        st.xBuf,
        nOff,
        /** @type {number} */ (stake[nid]),
        ik,
        fk,
      );
    } else {
      const stk = /** @type {number} */ (stake[nid]);
      evalFoldKFlat(st.uBuf, nOff, st.xBuf, actor[nid] === pSeat ? stk : -stk);
    }
  }
}

/** @param {BucketTreeState} st @param {number} base @param {readonly [Float32Array, Float32Array]} oppRoots @param {readonly [Int32Array, Int32Array]} iks @param {readonly [Float32Array, Float32Array]} fks @param {((nid: number, nOff: number) => void) | undefined} onSd */
function forwardBucketTreeBoth(st, base, oppRoots, iks, fks, onSd) {
  const { nNodes, kind, actor, stake, childOff, childCnt, children, rowOff } =
    st.tree;
  const [opp0, opp1] = oppRoots;
  for (let k = 0; k < BUCKET_K; k += 1) {
    st.xBuf[k] = /** @type {number} */ (opp0[k]);
    st.xBuf1[k] = /** @type {number} */ (opp1[k]);
  }
  for (let nid = 0; nid < nNodes; nid += 1) {
    const kd = /** @type {number} */ (kind[nid]);
    const nOff = nid * BUCKET_K;
    if (kd === KIND_DEC) {
      const sBase = /** @type {number} */ (rowOff[nid]) * BUCKET_K;
      const numAct = /** @type {number} */ (childCnt[nid]);
      const co = /** @type {number} */ (childOff[nid]);
      const act = actor[nid];
      regretMatchFlat(st.regs, base + sBase, numAct, st.sBuf, sBase);
      propagateReachFlat(
        st.xBuf,
        nOff,
        st.sBuf,
        sBase,
        children,
        co,
        numAct,
        act === 0,
      );
      propagateReachFlat(
        st.xBuf1,
        nOff,
        st.sBuf,
        sBase,
        children,
        co,
        numAct,
        act === 1,
      );
    } else if (kd === KIND_SD) {
      if (onSd) onSd(nid, nOff);
      else {
        const stk = /** @type {number} */ (stake[nid]);
        evalShowdownKFlat(st.uBuf, nOff, st.xBuf, nOff, stk, iks[0], fks[0]);
        evalShowdownKFlat(st.uBuf1, nOff, st.xBuf1, nOff, stk, iks[1], fks[1]);
      }
    } else {
      const stk = /** @type {number} */ (stake[nid]);
      const act = actor[nid];
      evalFoldKFlat(st.uBuf, nOff, st.xBuf, act === 0 ? stk : -stk);
      evalFoldKFlat(st.uBuf1, nOff, st.xBuf1, act === 1 ? stk : -stk);
    }
  }
}

/** @param {BucketTreeState} st @param {Float32Array} uBuf @param {number} nid @param {number} base @param {number} dp @param {number} dn @param {Uint8Array} vk */
function updateOwnFlatNode(st, uBuf, nid, base, dp, dn, vk) {
  const { childOff, childCnt, children, rowOff } = st.tree;
  const numAct = /** @type {number} */ (childCnt[nid]);
  const co = /** @type {number} */ (childOff[nid]);
  const nOff = nid * BUCKET_K;
  const sBase = /** @type {number} */ (rowOff[nid]) * BUCKET_K;
  const regOff = base + sBase;
  for (let a = 0; a < numAct; a += 1) {
    const cOff = /** @type {number} */ (children[co + a]) * BUCKET_K;
    const aOff = sBase + a * BUCKET_K;
    for (let k = 0; k < BUCKET_K; k += 1) {
      uBuf[nOff + k] =
        /** @type {number} */ (uBuf[nOff + k]) +
        /** @type {number} */ (st.sBuf[aOff + k]) *
          /** @type {number} */ (uBuf[cOff + k]);
    }
  }
  for (let a = 0; a < numAct; a += 1) {
    const cOff = /** @type {number} */ (children[co + a]) * BUCKET_K;
    const rOff = regOff + a * BUCKET_K;
    for (let k = 0; k < BUCKET_K; k += 1) {
      if (vk[k] === 0) continue;
      const prev = /** @type {number} */ (st.regs[rOff + k]);
      st.regs[rOff + k] =
        prev * (prev > 0 ? dp : dn) +
        /** @type {number} */ (uBuf[cOff + k]) -
        /** @type {number} */ (uBuf[nOff + k]);
    }
  }
}

/** @param {Float32Array} uBuf @param {number} nOff @param {Int32Array} children @param {number} co @param {number} numAct */
function addChildValuesFlat(uBuf, nOff, children, co, numAct) {
  for (let a = 0; a < numAct; a += 1) {
    const cOff = /** @type {number} */ (children[co + a]) * BUCKET_K;
    for (let k = 0; k < BUCKET_K; k += 1) {
      uBuf[nOff + k] =
        /** @type {number} */ (uBuf[nOff + k]) +
        /** @type {number} */ (uBuf[cOff + k]);
    }
  }
}

/** @param {BucketTreeState} st @param {number} boardIdx @param {0 | 1} pSeat @param {Uint8Array} vk @param {Float32Array} oppRoot @param {Int32Array} ik @param {Float32Array} fk */
export function traverseBucketTree(st, boardIdx, pSeat, vk, oppRoot, ik, fk) {
  const { nNodes, kind, actor, childOff, childCnt, children } = st.tree;
  const tickIdx = boardIdx * 2 + pSeat;
  const tick = atI32(st.ticks, tickIdx) + 1;
  st.ticks[tickIdx] = tick;
  const dp = /** @type {number} */ (DP_LUT[tick]);
  const dn = /** @type {number} */ (DN_LUT[tick]);
  const base = boardIdx * st.tree.totalRows * BUCKET_K;
  forwardBucketTree(st, base, pSeat, oppRoot, ik, fk);
  for (let nid = nNodes - 1; nid >= 0; nid -= 1) {
    if (kind[nid] !== KIND_DEC) continue;
    const nOff = nid * BUCKET_K;
    for (let k = 0; k < BUCKET_K; k += 1) st.uBuf[nOff + k] = 0;
    if (actor[nid] === pSeat) {
      updateOwnFlatNode(st, st.uBuf, nid, base, dp, dn, vk);
    } else {
      addChildValuesFlat(
        st.uBuf,
        nOff,
        children,
        /** @type {number} */ (childOff[nid]),
        /** @type {number} */ (childCnt[nid]),
      );
    }
  }
  return st.uBuf;
}

/** @param {BucketTreeState} st @param {number} boardIdx @param {readonly [Uint8Array, Uint8Array]} vks @param {readonly [Float32Array, Float32Array]} oppRoots @param {readonly [Int32Array, Int32Array]} iks @param {readonly [Float32Array, Float32Array]} fks @param {(nid: number, nOff: number) => void} [onSd] */
export function traverseBucketTreeBoth(
  st,
  boardIdx,
  vks,
  oppRoots,
  iks,
  fks,
  onSd,
) {
  const { nNodes, kind, actor, childOff, childCnt, children } = st.tree;
  const t0Idx = boardIdx * 2;
  const t0 = /** @type {number} */ (st.ticks[t0Idx]) + 1;
  const t1 = /** @type {number} */ (st.ticks[t0Idx + 1]) + 1;
  st.ticks[t0Idx] = t0;
  st.ticks[t0Idx + 1] = t1;
  const dp0 = /** @type {number} */ (DP_LUT[t0]);
  const dn0 = /** @type {number} */ (DN_LUT[t0]);
  const dp1 = /** @type {number} */ (DP_LUT[t1]);
  const dn1 = /** @type {number} */ (DN_LUT[t1]);
  const base = boardIdx * st.tree.totalRows * BUCKET_K;
  forwardBucketTreeBoth(st, base, oppRoots, iks, fks, onSd);
  for (let nid = nNodes - 1; nid >= 0; nid -= 1) {
    if (kind[nid] !== KIND_DEC) continue;
    const nOff = nid * BUCKET_K;
    for (let k = 0; k < BUCKET_K; k += 1) {
      st.uBuf[nOff + k] = 0;
      st.uBuf1[nOff + k] = 0;
    }
    const co = /** @type {number} */ (childOff[nid]);
    const numAct = /** @type {number} */ (childCnt[nid]);
    if (actor[nid] === 0) {
      updateOwnFlatNode(st, st.uBuf, nid, base, dp0, dn0, vks[0]);
      addChildValuesFlat(st.uBuf1, nOff, children, co, numAct);
    } else {
      updateOwnFlatNode(st, st.uBuf1, nid, base, dp1, dn1, vks[1]);
      addChildValuesFlat(st.uBuf, nOff, children, co, numAct);
    }
  }
}
