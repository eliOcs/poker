import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { evaluateHand5to7 } from "./cards.js";
import { FLOP_COMBOS, NUM_CARDS } from "./river-ranges.js";
import {
  buildStreetHandStrengthMap,
  flushDrawSuit,
  popcount5,
  straightDrawHits,
  summarizeBoard,
} from "./river-range-features.js";
import { atCard, atF32, atI32, atU8 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-range-features.js").BoardSummary} BoardSummary
 * @typedef {import("./river-range-features.js").FlopOrTurnBoard} FlopOrTurnBoard
 * @typedef {import("./river-terminals.js").TwoReaches} TwoReaches
 * @typedef {readonly [CardId, CardId, CardId, CardId]} FourCardBoard
 * @typedef {{ count: 1128 | 1176, c0: readonly CardId[], c1: readonly CardId[] }} StreetComboPairs
 * @typedef {{ hiddenDim: number, ctxW: Float32Array, ctxB: Float32Array, rangeW: Float32Array, fc2W: Float32Array, fc2B: Float32Array, fc3W: Float32Array, fc3B: Float32Array, headW: Float32Array, headB: Float32Array, h0: Float32Array, hMid: Float32Array, h1: Float32Array }} TurnCfvNet
 */

export const TURN_CLUSTERS = 64;
const TURN_CTX_DIM = 12;
const RANGE_IN_DIM = 2 * TURN_CLUSTERS;
const MAGIC = Buffer.from("TCFV01\0\0", "ascii");
const HEADER_BYTES = MAGIC.byteLength + 4;
const MAX_ABS_WEIGHT = 1000;
const DEFAULT_PATH = fileURLToPath(
  new URL("./turn-cfv-net.bin", import.meta.url),
);

const CARD_SUM0 = new Float32Array(NUM_CARDS);
const CARD_SUM1 = new Float32Array(NUM_CARDS);
const V_OPP0 = new Float32Array(FLOP_COMBOS);
const V_OPP1 = new Float32Array(FLOP_COMBOS);
const M_BOTH = new Float32Array(RANGE_IN_DIM);
const M0 = M_BOTH.subarray(0, TURN_CLUSTERS);
const M1 = M_BOTH.subarray(TURN_CLUSTERS, RANGE_IN_DIM);
const CW0 = new Float32Array(TURN_CLUSTERS);
const CW1 = new Float32Array(TURN_CLUSTERS);
const CTX_VEC = new Float32Array(TURN_CTX_DIM);
const RAW_OUT = new Float32Array(RANGE_IN_DIM);

/** @param {DataView} view @param {number} offset @param {number} count */
function readTensor(view, offset, count) {
  const arr = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const val = view.getFloat32(offset + i * 4, true);
    if (!(Math.abs(val) <= MAX_ABS_WEIGHT)) {
      throw new Error(`Turn CFV weight out of range at ${offset + i * 4}`);
    }
    arr[i] = val;
  }
  return arr;
}

/** @param {string} filePath @param {Buffer} [magic] @param {number} [ctxDim] @param {number} [rangeDim] @returns {TurnCfvNet} */
export function loadTurnCfvNet(
  filePath,
  magic = MAGIC,
  ctxDim = TURN_CTX_DIM,
  rangeDim = RANGE_IN_DIM,
) {
  const raw = fs.readFileSync(filePath);
  if (
    raw.byteLength < HEADER_BYTES ||
    !raw.subarray(0, magic.byteLength).equals(magic)
  ) {
    throw new Error("Invalid turn CFV net header");
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const h = view.getUint32(magic.byteLength, true);
  if (h < 8 || h > 1024) throw new Error(`Invalid turn CFV hidden_dim: ${h}`);
  const floats = h * (ctxDim + 1 + 2 * rangeDim + 2 * (h + 1)) + rangeDim;
  if (raw.byteLength !== HEADER_BYTES + floats * 4) {
    throw new Error(`Invalid turn CFV net size: ${raw.byteLength}`);
  }
  let off = HEADER_BYTES;
  /** @param {number} n */
  const take = (n) => {
    const arr = readTensor(view, off, n);
    off += n * 4;
    return arr;
  };
  return {
    hiddenDim: h,
    ctxW: take(h * ctxDim),
    ctxB: take(h),
    rangeW: take(h * rangeDim),
    fc2W: take(h * h),
    fc2B: take(h),
    fc3W: take(h * h),
    fc3B: take(h),
    headW: take(rangeDim * h),
    headB: take(rangeDim),
    h0: new Float32Array(h),
    hMid: new Float32Array(h),
    h1: new Float32Array(h),
  };
}

export const DEFAULT_TURN_NET = loadTurnCfvNet(
  DEFAULT_PATH,
  MAGIC,
  TURN_CTX_DIM,
  RANGE_IN_DIM,
);

/** @param {Float32Array} out @param {Float32Array} w @param {Float32Array} bias @param {Float32Array} inp @param {number} rows @param {number} cols @param {boolean} relu @param {Float32Array | undefined} [skip] */
export function linearLayer(out, w, bias, inp, rows, cols, relu, skip) {
  // Unrolled 4x with direct typed-array reads: keeps hot matvecs fast and avoids
  // overflowing V8's signed 32-bit coverage counter at larger hidden dimensions.
  const end4 = cols - (cols & 3);
  for (let i = 0; i < rows; i += 1) {
    let sum =
      /** @type {number} */ (bias[i]) +
      (skip ? /** @type {number} */ (skip[i]) : 0);
    const row = i * cols;
    let j = 0;
    for (; j < end4; j += 4) {
      const r = row + j;
      sum +=
        /** @type {number} */ (w[r]) * /** @type {number} */ (inp[j]) +
        /** @type {number} */ (w[r + 1]) * /** @type {number} */ (inp[j + 1]) +
        /** @type {number} */ (w[r + 2]) * /** @type {number} */ (inp[j + 2]) +
        /** @type {number} */ (w[r + 3]) * /** @type {number} */ (inp[j + 3]);
    }
    for (; j < cols; j += 1) {
      sum +=
        /** @type {number} */ (w[row + j]) * /** @type {number} */ (inp[j]);
    }
    out[i] = relu && sum < 0 ? 0 : sum;
  }
}

/** @param {FourCardBoard} board4 @param {BoardSummary} bs */
function extractTurnBoardFeatures(board4, bs) {
  let suitsGe2 = 0;
  for (let s = 0; s < 4; s += 1) if (atI32(bs.bSuits, s) >= 2) suitsGe2 += 1;
  let ranksGe2 = 0;
  for (let r = 0; r < 13; r += 1) if (atI32(bs.bRanks, r) >= 2) ranksGe2 += 1;
  let conn = 0;
  for (let s = 0; s < 9; s += 1) {
    if (popcount5((bs.bRmask >> s) & 0b11111) >= 3) conn += 1;
  }
  if (popcount5((bs.bRmask & 0b1111) | ((bs.bRmask >> 8) & 0b10000)) >= 3) {
    conn += 1;
  }
  const minR = Math.min(...board4.map((c) => c >> 2));
  return Float32Array.of(
    bs.maxSc / 4,
    Number(suitsGe2 >= 2),
    bs.maxRc / 4,
    Number(ranksGe2 >= 2),
    bs.bMaxR / 12,
    minR / 12,
    Math.min(conn, 5) / 5,
    Number(atI32(bs.bRanks, 12) > 0),
  );
}

/** @param {BoardSummary} bs @param {CardId} a @param {CardId} b @param {number} score */
function comboDrawClass(bs, a, b, score) {
  const fdSuit = flushDrawSuit(bs.bSuits, a, b);
  const hasSd =
    straightDrawHits(bs.bRmask | (1 << (a >> 2)) | (1 << (b >> 2)), score) >= 1;
  if (fdSuit === undefined) return hasSd ? 1 : 0;
  const nutFd =
    ((a & 3) === fdSuit && a >> 2 >= 11) ||
    ((b & 3) === fdSuit && b >> 2 >= 11);
  return hasSd || nutFd ? 3 : 2;
}

/** @param {FlopOrTurnBoard} board @param {BoardSummary} bs @param {StreetComboPairs} combos */
export function buildStreetClusters(board, bs, combos) {
  const hsMap = buildStreetHandStrengthMap(board);
  const clusters = new Uint8Array(combos.count);
  /** @type {CardId[]} */
  const cards = [board[0], board[0], ...board];
  for (let i = 0; i < combos.count; i += 1) {
    const a = atCard(combos.c0, i);
    const b = atCard(combos.c1, i);
    cards[0] = a;
    cards[1] = b;
    const hsBin = Math.min(
      15,
      Math.floor(atF32(hsMap, a * NUM_CARDS + b) * 16),
    );
    clusters[i] = hsBin * 4 + comboDrawClass(bs, a, b, evaluateHand5to7(cards));
  }
  return clusters;
}

/** @param {FourCardBoard} board4 @param {StreetComboPairs} combos */
export function buildTurnBoardClusters(board4, combos) {
  const vis = /** @type {[CardId, CardId, CardId, CardId]} */ ([...board4]);
  const bs = summarizeBoard(vis);
  const boardFeats = extractTurnBoardFeatures(board4, bs);
  return { boardFeats, clusters: buildStreetClusters(vis, bs, combos) };
}

/** @param {Float32Array} boardFeats @param {number} leafSpr @param {TurnCfvNet} [net] */
export function precomputeLeafCtx(boardFeats, leafSpr, net = DEFAULT_TURN_NET) {
  if (!(leafSpr >= 0)) {
    throw new Error(`Turn CFV leaf requires non-negative SPR, got ${leafSpr}`);
  }
  CTX_VEC.set(boardFeats, 0);
  CTX_VEC[8] = Math.log1p(leafSpr) / 3.5;
  CTX_VEC[9] = leafSpr / (1 + leafSpr);
  CTX_VEC[10] = 1 / (1 + leafSpr);
  CTX_VEC[11] = Math.min(leafSpr, 20) / 20;
  const out = new Float32Array(net.hiddenDim);
  linearLayer(
    out,
    net.ctxW,
    net.ctxB,
    CTX_VEC,
    net.hiddenDim,
    TURN_CTX_DIM,
    false,
  );
  return out;
}

/** @param {Float32Array} reach @param {Float32Array} cardSum @param {Float32Array} mass @param {Uint8Array} clusters @param {StreetComboPairs} combos */
function accumulateSide(reach, cardSum, mass, clusters, combos) {
  cardSum.fill(0);
  mass.fill(0);
  let tot = 0;
  for (let i = 0; i < combos.count; i += 1) {
    const x = atF32(reach, i);
    if (x === 0) continue;
    tot += x;
    const a = atCard(combos.c0, i);
    const b = atCard(combos.c1, i);
    const cl = atU8(clusters, i);
    cardSum[a] = atF32(cardSum, a) + x;
    cardSum[b] = atF32(cardSum, b) + x;
    mass[cl] = atF32(mass, cl) + x;
  }
  if (tot > 0) {
    const inv = 1 / tot;
    for (let k = 0; k < TURN_CLUSTERS; k += 1) mass[k] = atF32(mass, k) * inv;
  } else {
    mass.fill(1 / TURN_CLUSTERS);
  }
  return tot;
}

/** @param {Float32Array} r0 @param {Float32Array} r1 @param {number} tot0 @param {number} tot1 @param {Uint8Array} clusters @param {StreetComboPairs} combos */
function computeBlockerWeights(r0, r1, tot0, tot1, clusters, combos) {
  CW0.fill(0);
  CW1.fill(0);
  let joint = 0;
  for (let i = 0; i < combos.count; i += 1) {
    const a = atCard(combos.c0, i);
    const b = atCard(combos.c1, i);
    const x0 = atF32(r0, i);
    const x1 = atF32(r1, i);
    const vo1 = tot1 - atF32(CARD_SUM1, a) - atF32(CARD_SUM1, b) + x1;
    const vo0 = tot0 - atF32(CARD_SUM0, a) - atF32(CARD_SUM0, b) + x0;
    V_OPP1[i] = vo1;
    V_OPP0[i] = vo0;
    const cl = atU8(clusters, i);
    if (x0 !== 0) {
      const w = x0 * vo1;
      CW0[cl] = atF32(CW0, cl) + w;
      joint += w;
    }
    if (x1 !== 0) CW1[cl] = atF32(CW1, cl) + x1 * vo0;
  }
  return joint;
}

/** @param {Float32Array} ctxProj @param {TurnCfvNet} net */
function runTrunk(ctxProj, net) {
  const h = net.hiddenDim;
  linearLayer(net.h0, net.rangeW, ctxProj, M_BOTH, h, RANGE_IN_DIM, true);
  linearLayer(net.hMid, net.fc2W, net.fc2B, net.h0, h, h, true);
  linearLayer(net.h1, net.fc3W, net.fc3B, net.hMid, h, h, true, net.h0);
  linearLayer(RAW_OUT, net.headW, net.headB, net.h1, RANGE_IN_DIM, h, false);
}

/** @param {Float32Array} outEv @param {TwoReaches} huReaches @param {0 | 1} player @param {number} cMin @param {Float32Array} ctxProj @param {Uint8Array} clusters @param {StreetComboPairs} combos @param {TurnCfvNet} [net] */
export function evalTurnCfvLeaf(
  outEv,
  huReaches,
  player,
  cMin,
  ctxProj,
  clusters,
  combos,
  net = DEFAULT_TURN_NET,
) {
  const [r0, r1] = huReaches;
  const tot0 = accumulateSide(r0, CARD_SUM0, M0, clusters, combos);
  const tot1 = accumulateSide(r1, CARD_SUM1, M1, clusters, combos);
  if ((player === 0 ? tot1 : tot0) === 0) {
    outEv.fill(0, 0, combos.count);
    return;
  }
  const joint = computeBlockerWeights(r0, r1, tot0, tot1, clusters, combos);
  runTrunk(ctxProj, net);

  const [w0, w1, inv] =
    joint > 1e-12 * tot0 * tot1 ? [CW0, CW1, 1 / joint] : [M0, M1, 1];
  let sum = 0;
  for (let k = 0; k < TURN_CLUSTERS; k += 1) {
    sum += atF32(w0, k) * atF32(RAW_OUT, k);
    sum += atF32(w1, k) * atF32(RAW_OUT, TURN_CLUSTERS + k);
  }
  const delta = 0.5 * inv * sum;
  const riverPot = 1 + 2 * cMin;
  const vOff = player === 0 ? 0 : TURN_CLUSTERS;
  const vOpp = player === 0 ? V_OPP1 : V_OPP0;
  for (let i = 0; i < combos.count; i += 1) {
    outEv[i] =
      (0.5 + riverPot * (atF32(RAW_OUT, vOff + atU8(clusters, i)) - delta)) *
      atF32(vOpp, i);
  }
}
