import { NUM_CARDS, RIVER_COMBOS } from "./river-ranges.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-ranges.js").RiverCombos} RiverCombos
 * @typedef {import("./river-tree.js").FoldNode} FoldNode
 * @typedef {import("./river-tree.js").RiverPlayer} RiverPlayer
 * @typedef {import("./river-tree.js").ShowdownNode} ShowdownNode
 * @typedef {{ cardAll: Float32Array, cardPref: Float32Array, cardGrp: Float32Array, valid: Float32Array, win: Float32Array, lose: Float32Array }} OppBuffers
 */

/** @returns {OppBuffers} */
function createOppBuffers() {
  return {
    cardAll: new Float32Array(NUM_CARDS),
    cardPref: new Float32Array(NUM_CARDS),
    cardGrp: new Float32Array(NUM_CARDS),
    valid: new Float32Array(RIVER_COMBOS),
    win: new Float32Array(RIVER_COMBOS),
    lose: new Float32Array(RIVER_COMBOS),
  };
}

const OPP_U = createOppBuffers();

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
 * @param {RiverCombos} combos
 * @param {OppBuffers} buf
 * @returns {number}
 */
function computeValidOnly(reach, combos, buf) {
  const c0 = combos.c0;
  const c1 = combos.c1;
  buf.cardAll.fill(0);
  const total = accumulateCardMass(buf.cardAll, reach, c0, c1, 0, RIVER_COMBOS);
  if (total === 0) return 0;
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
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
 * @param {RiverCombos} combos
 * @param {OppBuffers} buf
 * @returns {number}
 */
function computeShowdownStats(reach, combos, buf) {
  const c0 = combos.c0;
  const c1 = combos.c1;
  buf.cardAll.fill(0);
  const total = accumulateCardMass(buf.cardAll, reach, c0, c1, 0, RIVER_COMBOS);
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
      buf.lose[i] = valid - win - tie;
    }
    if (grpTotal > 0) {
      flushGroupIntoPrefix(reach, c0, c1, start, end, buf);
      prefix += grpTotal;
    }
  }
  return total;
}

/** @param {Float32Array} outEv @param {FoldNode | ShowdownNode} node @param {readonly [Float32Array, Float32Array]} reaches @param {RiverPlayer} traverser @param {RiverCombos} combos */
export function evalRiverTerminal(outEv, node, reaches, traverser, combos) {
  /** @type {RiverPlayer} */
  const opp = traverser === 0 ? 1 : 0;
  const rOpp = reaches[opp];
  const cT = node.contribs[traverser];
  const cOpp = node.contribs[opp];
  if (node.kind === "fold") {
    const val = node.winner === traverser ? 1 + cOpp : -cT;
    if (computeValidOnly(rOpp, combos, OPP_U) === 0) {
      outEv.fill(0);
      return;
    }
    for (let i = 0; i < RIVER_COMBOS; i += 1) {
      outEv[i] = val * f32(OPP_U.valid, i);
    }
    return;
  }
  if (computeShowdownStats(rOpp, combos, OPP_U) === 0) {
    outEv.fill(0);
    return;
  }
  const halfTotal = 0.5 + Math.min(cT, cOpp);
  for (let i = 0; i < RIVER_COMBOS; i += 1) {
    outEv[i] =
      0.5 * f32(OPP_U.valid, i) +
      halfTotal * (f32(OPP_U.win, i) - f32(OPP_U.lose, i));
  }
}
