import { fileURLToPath } from "node:url";
import { ALL_CARD_IDS } from "./cards.js";
import {
  PF_CLASS,
  RANGE_NUM_CARDS,
  RANGE_PREFLOP_CLASSES,
} from "./river-range-features.js";
import { linearLayer, loadTurnCfvNet } from "./turn-cfv-net.js";
import { at, atF32, atI32, atU8 } from "./at.js";

/** @typedef {import("./turn-cfv-net.js").TurnCfvNet} PreflopCfvNet */

export const PF_CLASSES = RANGE_PREFLOP_CLASSES;
const PF_CTX_DIM = 4;
const PF_RANGE_DIM = 2 * PF_CLASSES;
const PF_MAGIC = Buffer.from("PCFV01\0\0", "ascii");
const DEFAULT_PATH = fileURLToPath(
  new URL("./preflop-cfv-net.bin", import.meta.url),
);

/** @param {number} a0 @param {number} b0 @param {number} a1 @param {number} b1 */
function collides(a0, b0, a1, b1) {
  return a1 === a0 || a1 === b0 || b1 === a0 || b1 === b0;
}

function buildPreflopTables() {
  const counts = new Float32Array(PF_CLASSES);
  const repA = new Int32Array(PF_CLASSES).fill(-1);
  const repB = new Int32Array(PF_CLASSES).fill(-1);
  /** @type {Array<[number, number, number]>} */
  const combos = [];
  for (let i = 0; i < ALL_CARD_IDS.length; i += 1) {
    const a = at(ALL_CARD_IDS, i);
    for (let j = i + 1; j < ALL_CARD_IDS.length; j += 1) {
      const b = at(ALL_CARD_IDS, j);
      const g = atU8(PF_CLASS, a * RANGE_NUM_CARDS + b);
      counts[g] = atF32(counts, g) + 1;
      if (repA[g] === -1) [repA[g], repB[g]] = [a, b];
      combos.push([a, b, g]);
    }
  }
  const disjoint = new Float32Array(PF_CLASSES * PF_CLASSES);
  for (let g0 = 0; g0 < PF_CLASSES; g0 += 1) {
    const [a0, b0, row] = [atI32(repA, g0), atI32(repB, g0), g0 * PF_CLASSES];
    for (const [a1, b1, g1] of combos) {
      if (collides(a0, b0, a1, b1)) continue;
      disjoint[row + g1] = atF32(disjoint, row + g1) + 1;
    }
    for (let g1 = 0; g1 < PF_CLASSES; g1 += 1) {
      disjoint[row + g1] = atF32(disjoint, row + g1) / atF32(counts, g1);
    }
  }
  return { disjoint, uniMass: counts.map((c) => c / 1326) };
}

export const { disjoint: PREFLOP_DISJOINT, uniMass: PF_UNI_MASS } =
  buildPreflopTables();

/** @param {string} [filePath] */
export function loadPreflopCfvNet(filePath = DEFAULT_PATH) {
  return loadTurnCfvNet(filePath, PF_MAGIC, PF_CTX_DIM, PF_RANGE_DIM);
}

export const DEFAULT_PF_NET = loadPreflopCfvNet();

/** @param {number} spr @param {PreflopCfvNet} [net] */
export function precomputePreflopCtx(spr, net = DEFAULT_PF_NET) {
  const s = spr > 0 ? spr : 0;
  const out = new Float32Array(net.hiddenDim);
  const ctx = Float32Array.of(
    Math.log1p(s) / 4.6,
    s / (1 + s),
    1 / (1 + s),
    Math.min(s, 100) / 100,
  );
  linearLayer(out, net.ctxW, net.ctxB, ctx, net.hiddenDim, PF_CTX_DIM, false);
  return out;
}

const VO0 = new Float32Array(PF_CLASSES);
const VO1 = new Float32Array(PF_CLASSES);
const M_BOTH = new Float32Array(PF_RANGE_DIM);
const [M0_N, M1_N] = [
  M_BOTH.subarray(0, PF_CLASSES),
  M_BOTH.subarray(PF_CLASSES, PF_RANGE_DIM),
];
const [CW0, CW1] = [new Float32Array(PF_CLASSES), new Float32Array(PF_CLASSES)];
const RAW_OUT = new Float32Array(PF_RANGE_DIM);

const SHARED_CARD_CLASSES = Array.from({ length: PF_CLASSES }, (_, i) => {
  const row = PREFLOP_DISJOINT.subarray(i * PF_CLASSES, (i + 1) * PF_CLASSES);
  const classes = Uint8Array.from(
    [...row.keys()].filter((j) => atF32(row, j) < 1),
  );
  const blocked = Float32Array.from(classes, (j) => 1 - atF32(row, j));
  return { classes, blocked };
});

/** @param {Float32Array} out @param {Float32Array} src */
export function matvecDisjoint(out, src) {
  // Direct typed-array reads keep this hot loop off V8's signed 32-bit coverage counter.
  let total = 0;
  for (let j = 0; j < PF_CLASSES; j += 1) total += atF32(src, j);
  for (let i = 0; i < PF_CLASSES; i += 1) {
    const { classes, blocked } = at(SHARED_CARD_CLASSES, i);
    let sum = total;
    for (let k = 0; k < classes.length; k += 1) {
      sum -=
        /** @type {number} */ (blocked[k]) *
        /** @type {number} */ (src[/** @type {number} */ (classes[k])]);
    }
    out[i] = sum;
  }
}

/** @param {Float32Array} out @param {Float32Array} src */
function normMass(out, src) {
  let sum = 0;
  for (let i = 0; i < PF_CLASSES; i += 1) sum += atF32(src, i);
  if (sum > 1e-30)
    for (let i = 0; i < PF_CLASSES; i += 1) out[i] = atF32(src, i) / sum;
  else out.set(PF_UNI_MASS);
  return sum;
}

/** @param {Float32Array} outEv @param {Float32Array} m0 @param {Float32Array} m1 @param {0 | 1} player @param {number} potBb @param {Float32Array} ctxProj @param {PreflopCfvNet} [net] */
export function evalPreflopCfvLeaf(
  outEv,
  m0,
  m1,
  player,
  potBb,
  ctxProj,
  net = DEFAULT_PF_NET,
) {
  matvecDisjoint(VO1, m1);
  matvecDisjoint(VO0, m0);
  const [s0, s1] = [normMass(M0_N, m0), normMass(M1_N, m1)];
  let joint = 0;
  for (let i = 0; i < PF_CLASSES; i += 1) {
    const w0 = atF32(m0, i) * atF32(VO1, i);
    CW0[i] = w0;
    CW1[i] = atF32(m1, i) * atF32(VO0, i);
    joint += w0;
  }
  const h = net.hiddenDim;
  linearLayer(net.h0, net.rangeW, ctxProj, M_BOTH, h, PF_RANGE_DIM, true);
  linearLayer(net.hMid, net.fc2W, net.fc2B, net.h0, h, h, true);
  linearLayer(net.h1, net.fc3W, net.fc3B, net.hMid, h, h, true, net.h0);
  linearLayer(RAW_OUT, net.headW, net.headB, net.h1, PF_RANGE_DIM, h, false);

  const useCw = joint > 1e-12 * s0 * s1;
  const [w0, w1] = useCw ? [CW0, CW1] : [M0_N, M1_N];
  const inv0 = 1 / Math.max(useCw ? joint : 1, 1e-12);
  let [dot0, dot1] = [0, 0];
  for (let i = 0; i < PF_CLASSES; i += 1) {
    dot0 += atF32(w0, i) * atF32(RAW_OUT, i);
    dot1 += atF32(w1, i) * atF32(RAW_OUT, PF_CLASSES + i);
  }
  const shift = 0.5 * inv0 * (dot0 + dot1);
  const off = player === 0 ? 0 : PF_CLASSES;
  const vOpp = player === 0 ? VO1 : VO0;
  for (let i = 0; i < PF_CLASSES; i += 1) {
    outEv[i] = potBb * (atF32(RAW_OUT, off + i) - shift) * atF32(vOpp, i);
  }
}
