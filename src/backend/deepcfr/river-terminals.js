import { NUM_CARDS, RIVER_COMBOS, TURN_COMBOS } from "./river-ranges.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-ranges.js").ComboCount} ComboCount
 * @typedef {import("./river-ranges.js").RiverCombos} RiverCombos
 * @typedef {import("./river-tree.js").FoldNode} FoldNode
 * @typedef {import("./river-tree.js").RiverPlayer} RiverPlayer
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {{ count: ComboCount, c0: readonly CardId[], c1: readonly CardId[] }} ComboPairs
 * @typedef {{ count: ComboCount, c0: readonly CardId[], c1: readonly CardId[], groupStarts: Int32Array, groupEnds: Int32Array, numGroups: number }} GroupedCombos
 * @typedef {readonly [Float32Array, Float32Array]} TwoReaches
 * @typedef {readonly [Float32Array, Float32Array, Float32Array]} ThreeReaches
 * @typedef {{ cardAll: Float32Array, cardPref: Float32Array, cardGrp: Float32Array, valid: Float32Array, win: Float32Array, tie: Float32Array, lose: Float32Array }} OppBuffers
 */

const THIRD = 1 / 3;

/** @returns {OppBuffers} */
function createOppBuffers() {
  return {
    cardAll: new Float32Array(NUM_CARDS),
    cardPref: new Float32Array(NUM_CARDS),
    cardGrp: new Float32Array(NUM_CARDS),
    valid: new Float32Array(TURN_COMBOS),
    win: new Float32Array(TURN_COMBOS),
    tie: new Float32Array(TURN_COMBOS),
    lose: new Float32Array(TURN_COMBOS),
  };
}

const OPP_U = createOppBuffers();
const OPP_V = createOppBuffers();

/** @param {Float32Array} a @param {number} i */
function f32(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`Float32Array index ${i}`);
  return v;
}

/** @param {Int32Array} a @param {number} i */
function i32(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`Int32Array index ${i}`);
  return v;
}

/** @param {readonly CardId[]} a @param {number} i @returns {CardId} */
function cardAt(a, i) {
  const v = a[i];
  if (v === undefined) throw new RangeError(`CardId array index ${i}`);
  return v;
}

/**
 * @param {Float32Array} cardSum
 * @param {Float32Array} reach
 * @param {readonly CardId[]} c0
 * @param {readonly CardId[]} c1
 * @param {number} start
 * @param {number} end
 * @returns {number}
 */
function accumulateCardMass(cardSum, reach, c0, c1, start, end) {
  let added = 0;
  for (let i = start; i < end; i += 1) {
    const r = f32(reach, i);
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
 * @param {Float32Array} reach
 * @param {ComboPairs} combos
 * @param {OppBuffers} buf
 * @returns {number}
 */
function computeValidOnly(reach, combos, buf) {
  const c0 = combos.c0;
  const c1 = combos.c1;
  buf.cardAll.fill(0);
  const total = accumulateCardMass(buf.cardAll, reach, c0, c1, 0, combos.count);
  if (total === 0) return 0;
  for (let i = 0; i < combos.count; i += 1) {
    const a = cardAt(c0, i);
    const b = cardAt(c1, i);
    buf.valid[i] =
      total - f32(buf.cardAll, a) - f32(buf.cardAll, b) + f32(reach, i);
  }
  return total;
}

/**
 * @param {Float32Array} reach
 * @param {readonly CardId[]} c0
 * @param {readonly CardId[]} c1
 * @param {number} start
 * @param {number} end
 * @param {OppBuffers} buf
 */
function flushGroupIntoPrefix(reach, c0, c1, start, end, buf) {
  for (let i = start; i < end; i += 1) {
    const r = f32(reach, i);
    if (r === 0) continue;
    const a = cardAt(c0, i);
    const b = cardAt(c1, i);
    buf.cardPref[a] = f32(buf.cardPref, a) + r;
    buf.cardPref[b] = f32(buf.cardPref, b) + r;
    buf.cardGrp[a] = 0;
    buf.cardGrp[b] = 0;
  }
}

/**
 * @param {Float32Array} reach
 * @param {GroupedCombos} combos
 * @param {OppBuffers} buf
 * @returns {number}
 */
function computeShowdownStats(reach, combos, buf) {
  const c0 = combos.c0;
  const c1 = combos.c1;
  buf.cardAll.fill(0);
  const total = accumulateCardMass(buf.cardAll, reach, c0, c1, 0, combos.count);
  if (total === 0) return 0;

  buf.cardPref.fill(0);
  buf.cardGrp.fill(0);
  let prefix = 0;
  for (let g = 0; g < combos.numGroups; g += 1) {
    const start = i32(combos.groupStarts, g);
    const end = i32(combos.groupEnds, g);
    const grpTotal = accumulateCardMass(buf.cardGrp, reach, c0, c1, start, end);
    for (let i = start; i < end; i += 1) {
      const a = cardAt(c0, i);
      const b = cardAt(c1, i);
      const ri = f32(reach, i);
      const valid = total - f32(buf.cardAll, a) - f32(buf.cardAll, b) + ri;
      const win = prefix - f32(buf.cardPref, a) - f32(buf.cardPref, b);
      const tie = grpTotal - f32(buf.cardGrp, a) - f32(buf.cardGrp, b) + ri;
      buf.valid[i] = valid;
      buf.win[i] = win;
      buf.tie[i] = tie;
      buf.lose[i] = valid - win - tie;
    }
    if (grpTotal > 0) {
      flushGroupIntoPrefix(reach, c0, c1, start, end, buf);
      prefix += grpTotal;
    }
  }
  return total;
}

/** @param {Float32Array} outEv @param {Float32Array} rU @param {Float32Array} rV @param {number} val @param {RiverCombos} combos */
function evalThreeWayConst(outEv, rU, rV, val, combos) {
  const uTot = computeValidOnly(rU, combos, OPP_U);
  const vTot = computeValidOnly(rV, combos, OPP_V);
  if (uTot === 0 || vTot === 0) {
    outEv.fill(0);
    return;
  }
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    outEv[i] = val * f32(OPP_U.valid, i) * f32(OPP_V.valid, i);
  }
}

/** @param {Float32Array} outEv @param {Float32Array} rActive @param {Float32Array} rFolded @param {number} cT @param {number} cActive @param {number} cFolded @param {RiverCombos} combos */
function evalThreeWayAfterOneFold(
  outEv,
  rActive,
  rFolded,
  cT,
  cActive,
  cFolded,
  combos,
) {
  const fTot = computeValidOnly(rFolded, combos, OPP_V);
  const aTot = computeShowdownStats(rActive, combos, OPP_U);
  if (fTot === 0 || aTot === 0) {
    outEv.fill(0);
    return;
  }
  const eff = Math.min(cT, cActive);
  const halfDeadMain = 0.5 * (1 + Math.min(cFolded, eff));
  const deadSideForTraverser = Math.max(0, Math.min(cFolded, cT) - cActive);
  const baseEv = halfDeadMain + deadSideForTraverser;
  const halfPlusEff = halfDeadMain + eff;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    outEv[i] =
      f32(OPP_V.valid, i) *
      (baseEv * f32(OPP_U.valid, i) +
        halfPlusEff * (f32(OPP_U.win, i) - f32(OPP_U.lose, i)));
  }
}

/** @param {Float32Array} outEv @param {Float32Array} rU @param {Float32Array} rV @param {number} cT @param {number} cU @param {number} cV @param {RiverCombos} combos */
function evalThreeWayShowdown(outEv, rU, rV, cT, cU, cV, combos) {
  const uTot = computeShowdownStats(rU, combos, OPP_U);
  const vTot = computeShowdownStats(rV, combos, OPP_V);
  if (uTot === 0 || vTot === 0) {
    outEv.fill(0);
    return;
  }
  const cMin = Math.min(cT, cU, cV);
  const mainPot = 1 + 3 * cMin;
  const sideU = Math.max(0, Math.min(cT, cU) - cMin);
  const sideV = Math.max(0, Math.min(cT, cV) - cMin);
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    const wU = f32(OPP_U.win, i);
    const tU = f32(OPP_U.tie, i);
    const vU = f32(OPP_U.valid, i);
    const wV = f32(OPP_V.win, i);
    const tV = f32(OPP_V.tie, i);
    const vV = f32(OPP_V.valid, i);
    const s = mainPot * (wU * wV + 0.5 * (tU * wV + wU * tV) + THIRD * tU * tV);
    const side =
      (sideU > 0 ? sideU * (wU - f32(OPP_U.lose, i)) * vV : 0) +
      (sideV > 0 ? sideV * (wV - f32(OPP_V.lose, i)) * vU : 0);
    outEv[i] = s - cMin * vU * vV + side;
  }
}

/** @param {Float32Array} outEv @param {Extract<FoldNode | ShowdownNode, { arity: 3 }>} node @param {ThreeReaches} reaches @param {RiverPlayer} traverser @param {RiverCombos} combos */
function evalThreeWayTerminal(outEv, node, reaches, traverser, combos) {
  /** @type {RiverPlayer} */
  const u = traverser === 0 ? 1 : 0;
  /** @type {RiverPlayer} */
  const v = traverser === 2 ? 1 : 2;
  const rU = reaches[u];
  const rV = reaches[v];
  const cT = node.contribs[traverser];
  const cU = node.contribs[u];
  const cV = node.contribs[v];
  if (node.kind === "fold") {
    const val = node.winner === traverser ? 1 + cU + cV : -cT;
    evalThreeWayConst(outEv, rU, rV, val, combos);
  } else if (node.foldedPlayer === traverser) {
    evalThreeWayConst(outEv, rU, rV, -cT, combos);
  } else if (node.foldedPlayer === v) {
    evalThreeWayAfterOneFold(outEv, rU, rV, cT, cU, cV, combos);
  } else if (node.foldedPlayer === u) {
    evalThreeWayAfterOneFold(outEv, rV, rU, cT, cV, cU, combos);
  } else {
    evalThreeWayShowdown(outEv, rU, rV, cT, cU, cV, combos);
  }
}

/** @typedef {(out: Float32Array, reaches: TwoReaches, p: 0 | 1, cMin: number, node: Extract<ShowdownNode, { arity: 2 }>) => void} TwoWayShowdownEvaluator */

/** @param {Float32Array} out @param {FoldNode | ShowdownNode} node @param {TwoReaches | ThreeReaches} reaches @param {RiverPlayer} p @param {ComboPairs} combos @param {TwoWayShowdownEvaluator} evalSd */
export function dispatchTwoWayTerminal(out, node, reaches, p, combos, evalSd) {
  if (reaches.length !== 2 || node.arity !== 2 || p === 2) {
    throw new Error("Mismatched terminal arity and reach vector");
  }
  evalTwoWayTerminalWith(out, node, reaches, p, combos, evalSd);
}

/** @param {Float32Array} outEv @param {FoldNode | ShowdownNode} node @param {TwoReaches | ThreeReaches} reaches @param {RiverPlayer} traverser @param {RiverCombos} combos */
export function evalRiverTerminal(outEv, node, reaches, traverser, combos) {
  if (reaches.length === 3 && node.arity === 3) {
    evalThreeWayTerminal(outEv, node, reaches, traverser, combos);
    return;
  }
  dispatchTwoWayTerminal(
    outEv,
    node,
    reaches,
    traverser,
    combos,
    (o, r, p, cMin) => {
      evalTwoWayShowdown(o, r[p === 0 ? 1 : 0], 0.5 + cMin, combos);
    },
  );
}

/** @param {Float32Array} out @param {Float32Array} rOpp @param {number} val @param {ComboPairs} combos */
export function evalTwoWayFold(out, rOpp, val, combos) {
  if (computeValidOnly(rOpp, combos, OPP_U) === 0) {
    out.fill(0, 0, combos.count);
    return;
  }
  for (let i = 0; i < combos.count; i += 1) out[i] = val * f32(OPP_U.valid, i);
}

/** @param {Float32Array} outEv @param {Float32Array} rOpp @param {number} halfTotal @param {GroupedCombos} combos @param {{ val: number, out: Float32Array }} [fold] */
export function evalTwoWayShowdown(outEv, rOpp, halfTotal, combos, fold) {
  if (computeShowdownStats(rOpp, combos, OPP_U) === 0) {
    outEv.fill(0, 0, combos.count);
    fold?.out.fill(0, 0, combos.count);
    return false;
  }
  for (let i = 0; i < combos.count; i += 1) {
    const valid = f32(OPP_U.valid, i);
    outEv[i] =
      0.5 * valid + halfTotal * (f32(OPP_U.win, i) - f32(OPP_U.lose, i));
    if (fold) fold.out[i] = fold.val * valid;
  }
  return true;
}

/** @param {Float32Array} out @param {Extract<FoldNode | ShowdownNode, { arity: 2 }>} node @param {TwoReaches} reaches @param {0 | 1} p @param {ComboPairs} combos @param {TwoWayShowdownEvaluator} evalSd */
function evalTwoWayTerminalWith(out, node, reaches, p, combos, evalSd) {
  /** @type {0 | 1} */
  const opp = p === 0 ? 1 : 0;
  const [cT, cOpp] = [node.contribs[p], node.contribs[opp]];
  if (node.kind === "fold") {
    evalTwoWayFold(
      out,
      reaches[opp],
      node.winner === p ? 1 + cOpp : -cT,
      combos,
    );
    return;
  }
  evalSd(out, reaches, p, Math.min(cT, cOpp), node);
}
