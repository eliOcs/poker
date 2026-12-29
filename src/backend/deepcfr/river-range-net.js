import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { evaluateHand5to7 } from "./cards.js";
import {
  PF_CLASS,
  PF_FEATS,
  RANGE_COMBO_DIM,
  RANGE_CTX_DIM,
  RANGE_NUM_CARDS,
  RANGE_PREFLOP_CLASSES,
  RANGE_PREFLOP_FEAT_DIM,
  buildStreetHandStrengthMap,
  fillPostflopComboFeatures,
  flopOrTurnBoard,
  summarizeBoard,
  writeActionContext,
} from "./river-range-features.js";
import {
  NUM_ACTIONS,
  applyConcreteActionInPlace,
  computeLegalActions,
  dealInitialState,
} from "./state.js";
import { at, atCard, atF32, atU8 } from "./at.js";

/**
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./river-range-features.js").PreRiverState} PreRiverState
 * @typedef {import("./state.js").ActionRecord} ActionRecord
 * @typedef {import("./state.js").FiveCardBoard} FiveCardBoard
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {LegalAction["actionId"]} ActionId
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {1081 | 1128 | 1176} ComboCount
 * @typedef {{ count: number, c0: readonly CardId[], c1: readonly CardId[] }} ComboPairs
 * @typedef {{ street: 1, combos: { count: 1176, c0: readonly CardId[], c1: readonly CardId[] } } | { street: 2, combos: { count: 1128, c0: readonly CardId[], c1: readonly CardId[] } } | { street: 3, combos: { count: 1081, c0: readonly CardId[], c1: readonly CardId[] } }} StreetEntryCombos
 * @typedef {readonly [SeatIndex, SeatIndex] | readonly [SeatIndex, SeatIndex, SeatIndex]} EntrySeats
 * @typedef {[Float32Array, Float32Array] | [Float32Array, Float32Array, Float32Array]} EntryRanges
 * @typedef {{ from: 0 | 1, until: 1 | 2 | 3 }} StreetSpan - `until` is not included
 * @typedef {object} RiverRangeNet
 * @property {Float32Array} ctxW1
 * @property {Float32Array} ctxB1
 * @property {Float32Array} ctxW2
 * @property {Float32Array} ctxB2
 * @property {Float32Array} comboW1
 * @property {Float32Array} fc2W
 * @property {Float32Array} fc2B
 * @property {Float32Array} headW
 * @property {Float32Array} headB
 */

const HIDDEN_DIM = 32;
const LIKELIHOOD_FLOOR = 0.08;
let likelihoodFloor = LIKELIHOOD_FLOOR;
const RANGE_NET_MAGIC = Buffer.from("RNGEV1\0\0", "ascii");
const TOTAL_WEIGHT_FLOATS =
  HIDDEN_DIM * RANGE_CTX_DIM +
  HIDDEN_DIM +
  HIDDEN_DIM * HIDDEN_DIM +
  HIDDEN_DIM +
  HIDDEN_DIM * RANGE_COMBO_DIM +
  HIDDEN_DIM * HIDDEN_DIM +
  HIDDEN_DIM +
  NUM_ACTIONS * HIDDEN_DIM +
  NUM_ACTIONS;
const EXPECTED_BYTES = RANGE_NET_MAGIC.byteLength + TOTAL_WEIGHT_FLOATS * 4;
// Trained weights stay below 4. Five layers of at most 33 inputs each keep
// every logit far inside float32 with weights below this bound.
const MAX_ABS_WEIGHT = 1000;

const DEFAULT_WEIGHTS_PATH = fileURLToPath(
  new URL("./river-range-net.bin", import.meta.url),
);

/**
 * @param {DataView} view
 * @param {number} offset
 * @param {number} count
 */
function readFloatSlice(view, offset, count) {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const val = view.getFloat32(offset + i * 4, true);
    if (!(Math.abs(val) <= MAX_ABS_WEIGHT)) {
      throw new Error(
        `Weight out of range at byte offset ${offset + i * 4}: ${val}`,
      );
    }
    out[i] = val;
  }
  return { arr: out, nextOffset: offset + count * 4 };
}

/**
 * @param {string} filePath
 * @returns {RiverRangeNet}
 */
export function loadRiverRangeNet(filePath) {
  const raw = fs.readFileSync(filePath);
  if (raw.byteLength !== EXPECTED_BYTES) {
    throw new Error(
      `Invalid river range net size: expected ${EXPECTED_BYTES} bytes, got ${raw.byteLength}`,
    );
  }
  if (!raw.subarray(0, RANGE_NET_MAGIC.byteLength).equals(RANGE_NET_MAGIC)) {
    throw new Error("Invalid river range net magic header");
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let off = RANGE_NET_MAGIC.byteLength;
  const s1 = readFloatSlice(view, off, HIDDEN_DIM * RANGE_CTX_DIM);
  off = s1.nextOffset;
  const s2 = readFloatSlice(view, off, HIDDEN_DIM);
  off = s2.nextOffset;
  const s3 = readFloatSlice(view, off, HIDDEN_DIM * HIDDEN_DIM);
  off = s3.nextOffset;
  const s4 = readFloatSlice(view, off, HIDDEN_DIM);
  off = s4.nextOffset;
  const s5 = readFloatSlice(view, off, HIDDEN_DIM * RANGE_COMBO_DIM);
  off = s5.nextOffset;
  const s6 = readFloatSlice(view, off, HIDDEN_DIM * HIDDEN_DIM);
  off = s6.nextOffset;
  const s7 = readFloatSlice(view, off, HIDDEN_DIM);
  off = s7.nextOffset;
  const s8 = readFloatSlice(view, off, NUM_ACTIONS * HIDDEN_DIM);
  off = s8.nextOffset;
  const s9 = readFloatSlice(view, off, NUM_ACTIONS);
  return {
    ctxW1: s1.arr,
    ctxB1: s2.arr,
    ctxW2: s3.arr,
    ctxB2: s4.arr,
    comboW1: s5.arr,
    fc2W: s6.arr,
    fc2B: s7.arr,
    headW: s8.arr,
    headB: s9.arr,
  };
}

const DEFAULT_RANGE_NET = loadRiverRangeNet(DEFAULT_WEIGHTS_PATH);

const CTX_X = new Float32Array(RANGE_CTX_DIM);
const CTX_H1 = new Float32Array(HIDDEN_DIM);
const CTX_H2 = new Float32Array(HIDDEN_DIM);
const TMP_H1 = new Float32Array(HIDDEN_DIM);
const TMP_H2 = new Float32Array(HIDDEN_DIM);
const TMP_LOGITS = new Float32Array(NUM_ACTIONS);
const PF_CLASS_MULT = new Float32Array(RANGE_PREFLOP_CLASSES);
const PF_CLASS_SEEN = new Uint8Array(RANGE_PREFLOP_CLASSES);
const COMBO_FEAT_BUF = new Float32Array(RANGE_COMBO_DIM);

/**
 * @param {Float32Array} cw
 * @param {Float32Array} feat
 * @param {Float32Array} dst
 * @param {number} outOff
 * @param {number} featLen
 */
function projectComboRow(cw, feat, dst, outOff, featLen) {
  for (let h = 0; h < HIDDEN_DIM; h += 1) {
    const wOff = h * RANGE_COMBO_DIM;
    let sum = 0;
    for (let c = 0; c < featLen; c += 1) {
      sum += atF32(cw, wOff + c) * atF32(feat, c);
    }
    dst[outOff + h] = sum;
  }
}

/**
 * @param {RiverRangeNet} rnet
 * @param {ComboPairs} combos
 */
function precomputePreflopProj(rnet, combos) {
  const proj = new Float32Array(combos.count * HIDDEN_DIM);
  const cw = rnet.comboW1;
  for (let i = 0; i < combos.count; i += 1) {
    const pfOff =
      (atCard(combos.c0, i) * RANGE_NUM_CARDS + atCard(combos.c1, i)) *
      RANGE_PREFLOP_FEAT_DIM;
    for (let c = 0; c < RANGE_PREFLOP_FEAT_DIM; c += 1) {
      COMBO_FEAT_BUF[c] = atF32(PF_FEATS, pfOff + c);
    }
    projectComboRow(
      cw,
      COMBO_FEAT_BUF,
      proj,
      i * HIDDEN_DIM,
      RANGE_PREFLOP_FEAT_DIM,
    );
  }
  return proj;
}

/**
 * @param {RiverRangeNet} rnet
 * @param {ComboPairs} combos
 * @param {FiveCardBoard} board
 * @param {1 | 2} street
 */
function precomputePostflopProj(rnet, combos, board, street) {
  const visBoard = flopOrTurnBoard(board, street);
  const hsMap = buildStreetHandStrengthMap(visBoard);
  const bs = summarizeBoard(visBoard);
  /** @type {CardId[]} */
  const cards = [atCard(board, 0), atCard(board, 0), ...visBoard];
  const proj = new Float32Array(combos.count * HIDDEN_DIM);
  const cw = rnet.comboW1;

  for (let i = 0; i < combos.count; i += 1) {
    const a = atCard(combos.c0, i);
    const b = atCard(combos.c1, i);
    cards[0] = a;
    cards[1] = b;
    fillPostflopComboFeatures(
      COMBO_FEAT_BUF,
      a,
      b,
      evaluateHand5to7(cards),
      hsMap,
      bs,
    );
    projectComboRow(cw, COMBO_FEAT_BUF, proj, i * HIDDEN_DIM, RANGE_COMBO_DIM);
  }
  return proj;
}

/** @param {RiverRangeNet} rnet */
function projectContext(rnet) {
  const cw1 = rnet.ctxW1;
  const cb1 = rnet.ctxB1;
  for (let h = 0; h < HIDDEN_DIM; h += 1) {
    let sum = atF32(cb1, h);
    const off = h * RANGE_CTX_DIM;
    for (let c = 0; c < RANGE_CTX_DIM; c += 1) {
      sum += atF32(cw1, off + c) * atF32(CTX_X, c);
    }
    CTX_H1[h] = sum > 0 ? sum : 0;
  }
  const cw2 = rnet.ctxW2;
  const cb2 = rnet.ctxB2;
  for (let h = 0; h < HIDDEN_DIM; h += 1) {
    let sum = atF32(cb2, h);
    const off = h * HIDDEN_DIM;
    for (let c = 0; c < HIDDEN_DIM; c += 1) {
      sum += atF32(cw2, off + c) * atF32(CTX_H1, c);
    }
    CTX_H2[h] = sum;
  }
}

/**
 * @param {RiverRangeNet} rnet
 * @param {Float32Array} comboProj
 * @param {number} pOff
 * @param {readonly ActionId[]} legalIds
 * @param {ActionId} actId
 */
function comboActionLikelihood(rnet, comboProj, pOff, legalIds, actId) {
  for (let h = 0; h < HIDDEN_DIM; h += 1) {
    const v = atF32(CTX_H2, h) + atF32(comboProj, pOff + h);
    TMP_H1[h] = v > 0 ? v : 0;
  }
  const fc2W = rnet.fc2W;
  const fc2B = rnet.fc2B;
  for (let h = 0; h < HIDDEN_DIM; h += 1) {
    let sum = atF32(fc2B, h);
    const off = h * HIDDEN_DIM;
    for (let c = 0; c < HIDDEN_DIM; c += 1) {
      sum += atF32(fc2W, off + c) * atF32(TMP_H1, c);
    }
    TMP_H2[h] = (sum > 0 ? sum : 0) + atF32(TMP_H1, h);
  }
  const headW = rnet.headW;
  const headB = rnet.headB;
  let maxLogit = -Infinity;
  for (const a of legalIds) {
    let sum = atF32(headB, a);
    const off = a * HIDDEN_DIM;
    for (let h = 0; h < HIDDEN_DIM; h += 1) {
      sum += atF32(headW, off + h) * atF32(TMP_H2, h);
    }
    TMP_LOGITS[a] = sum;
    maxLogit = Math.max(maxLogit, atF32(TMP_LOGITS, a));
  }
  let sumExp = 0;
  for (const a of legalIds) sumExp += Math.exp(atF32(TMP_LOGITS, a) - maxLogit);
  const pAct = Math.exp(atF32(TMP_LOGITS, actId) - maxLogit) / sumExp;
  return likelihoodFloor + (1 - likelihoodFloor) * pAct;
}

/**
 * @param {RiverRangeNet} rnet
 * @param {Float32Array} range
 * @param {Float32Array} comboProj
 * @param {ComboPairs} combos
 * @param {boolean} isPreflop
 * @param {readonly LegalAction[]} legal
 * @param {ActionId} actId
 */
function applyActionLikelihood(
  rnet,
  range,
  comboProj,
  combos,
  isPreflop,
  legal,
  actId,
) {
  projectContext(rnet);
  const legalIds = legal.map((act) => act.actionId);
  if (isPreflop) PF_CLASS_SEEN.fill(0);

  for (let i = 0; i < combos.count; i += 1) {
    if (isPreflop) {
      const cls = atU8(
        PF_CLASS,
        atCard(combos.c0, i) * RANGE_NUM_CARDS + atCard(combos.c1, i),
      );
      if (atU8(PF_CLASS_SEEN, cls) === 1) {
        range[i] = atF32(range, i) * atF32(PF_CLASS_MULT, cls);
        continue;
      }
      const mult = comboActionLikelihood(
        rnet,
        comboProj,
        i * HIDDEN_DIM,
        legalIds,
        actId,
      );
      PF_CLASS_SEEN[cls] = 1;
      PF_CLASS_MULT[cls] = mult;
      range[i] = atF32(range, i) * mult;
      continue;
    }
    const mult = comboActionLikelihood(
      rnet,
      comboProj,
      i * HIDDEN_DIM,
      legalIds,
      actId,
    );
    range[i] = atF32(range, i) * mult;
  }
}

/**
 * Only seats still in the hand, which never folded, update their ranges.
 * @param {Pick<ActionRecord, "action">} rec
 * @param {readonly LegalAction[]} legal
 * @returns {ActionId | undefined}
 */
export function mapRecordedActionId(rec, legal) {
  if (rec.action.kind === "call") {
    return legal.find((act) => act.kind === "checkCall")?.actionId;
  }
  const raiseTo =
    /** @type {Extract<ActionRecord["action"], { kind: "raise" }>} */ (
      rec.action
    ).to;
  /** @type {ActionId | undefined} */
  let bestId;
  let bestDiff = Infinity;
  for (const act of legal) {
    if (act.kind !== "raise") continue;
    const diff = Math.abs(act.raiseTo - raiseTo);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestId = act.actionId;
    }
  }
  return bestId;
}

/**
 * @param {RiverRangeNet} rnet
 * @param {(Float32Array | undefined)[]} projByStreet
 * @param {ComboPairs} combos
 * @param {FiveCardBoard} board
 * @param {0 | 1 | 2} street
 * @returns {Float32Array}
 */
function getOrBuildStreetProj(rnet, projByStreet, combos, board, street) {
  const existing = projByStreet[street];
  if (existing) return existing;
  const built =
    street === 0
      ? precomputePreflopProj(rnet, combos)
      : precomputePostflopProj(rnet, combos, board, street);
  projByStreet[street] = built;
  return built;
}

/**
 * @param {RiverRangeNet} rnet
 * @param {PreRiverState} sim
 * @param {SeatIndex} actor
 * @param {ActionRecord} rec
 * @param {number} pfRaises
 * @param {Float32Array} range
 * @param {(Float32Array | undefined)[]} projByStreet
 * @param {ComboPairs} combos
 * @param {FiveCardBoard} board
 */
function updateActorRangeForRecord(
  rnet,
  sim,
  actor,
  rec,
  pfRaises,
  range,
  projByStreet,
  combos,
  board,
) {
  const legal = computeLegalActions(sim);
  const actId = mapRecordedActionId(rec, legal);
  if (actId === undefined) return;
  const proj = getOrBuildStreetProj(
    rnet,
    projByStreet,
    combos,
    board,
    sim.street,
  );
  writeActionContext(CTX_X, sim, actor, pfRaises, legal);
  applyActionLikelihood(
    rnet,
    range,
    proj,
    combos,
    sim.street === 0,
    legal,
    actId,
  );
}

/** @param {Float32Array} range */
function normalizeRange(range) {
  let sum = 0;
  for (let i = 0; i < range.length; i += 1) sum += at(range, i);
  if (sum <= 0) {
    throw new Error("Distilled river range collapsed to zero");
  }
  const inv = 1 / sum;
  for (let i = 0; i < range.length; i += 1) {
    range[i] = at(range, i) * inv;
  }
}

/** @param {EntrySeats} seats @param {number} n */
export function createSeatRanges(seats, n) {
  const r0 = new Float32Array(n).fill(1);
  const r1 = new Float32Array(n).fill(1);
  const r2 = seats.length === 3 ? new Float32Array(n).fill(1) : undefined;
  /** @type {EntryRanges} */
  const ranges = r2 ? [r0, r1, r2] : [r0, r1];
  const rangeBySeat = new Map([
    [seats[0], r0],
    [seats[1], r1],
  ]);
  if (seats.length === 3 && r2) rangeBySeat.set(seats[2], r2);
  return { ranges, rangeBySeat };
}

/**
 * @param {NLHEState} state
 * @param {ComboPairs} combos
 * @param {Map<SeatIndex, Float32Array>} rangeBySeat
 * @param {StreetSpan} span
 * @param {RiverRangeNet} rnet
 */
function replayDistilledRanges(state, combos, rangeBySeat, span, rnet) {
  const sim = dealInitialState(
    state.button,
    state.initialStacks,
    state.hole,
    state.board,
  );
  /** @type {(Float32Array | undefined)[]} */
  const projByStreet = [undefined, undefined, undefined];
  let pfRaises = 0;

  for (const rec of state.history) {
    if (rec.street === 3 || rec.street >= span.until) break;
    const preRiverSim = { ...sim, street: rec.street };
    // The simulation replays the very history it reads, one action at a time.
    const actor = /** @type {{ kind: "active", actingSeat: SeatIndex }} */ (
      sim.phase
    ).actingSeat;
    const range = rangeBySeat.get(actor);
    if (range && rec.street >= span.from) {
      updateActorRangeForRecord(
        rnet,
        preRiverSim,
        actor,
        rec,
        pfRaises,
        range,
        projByStreet,
        combos,
        state.board,
      );
    }
    if (rec.action.kind === "raise" && sim.street === 0) pfRaises += 1;
    applyConcreteActionInPlace(sim, rec.action);
  }
}

/**
 * @param {NLHEState} state
 * @param {ComboPairs} combos
 * @param {EntrySeats} seats
 * @param {StreetSpan} span
 * @param {RiverRangeNet} [rnet]
 */
export function estimateDistilledLikelihoods(
  state,
  combos,
  seats,
  span,
  rnet = DEFAULT_RANGE_NET,
) {
  const { ranges, rangeBySeat } = createSeatRanges(seats, combos.count);
  replayDistilledRanges(state, combos, rangeBySeat, span, rnet);
  for (const range of ranges) normalizeRange(range);
  return ranges;
}

/** @param {NLHEState} state @param {ComboPairs} combos @param {SeatIndex} seat @param {number} floor */
export function estimateDistilledSeatRange(state, combos, seat, floor) {
  const range = new Float32Array(combos.count).fill(1);
  likelihoodFloor = floor;
  try {
    replayDistilledRanges(
      state,
      combos,
      new Map([[seat, range]]),
      { from: 0, until: 3 },
      DEFAULT_RANGE_NET,
    );
  } finally {
    likelihoodFloor = LIKELIHOOD_FLOOR;
  }
  normalizeRange(range);
  return range;
}
