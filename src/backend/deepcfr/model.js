import fs from "node:fs";
import { ABSENT_CARD } from "./cards.js";
import { NLHE_FEATURE_DIM, encodeState } from "./features.js";
import { estimateHuFlopLeafRanges, refineFlopProbs } from "./flop-search.js";
import { estimatePreflopRanges } from "./preflop-ranges.js";
import {
  estimateHuPreflopLeafRanges,
  refinePreflopProbs,
} from "./preflop-search.js";
import { chipsKeepFaceValue } from "./prize-money.js";
import { reconstructStateFromRequest } from "./request.js";
import { refineRiverProbs } from "./river-search.js";
import {
  identifyFlopSubgame,
  identifyRiverSubgame,
  identifyTurnSubgame,
} from "./river-tree.js";
import {
  forwardRnadPolicyLogits,
  isRnadBuffer,
  loadRnadModelFromBuffer,
  playsEveryGame,
} from "./rnad-model.js";
import { NUM_ACTIONS, NUM_SEATS, computeLegalActions } from "./state.js";
import { estimateHuTurnLeafRanges, refineTurnProbs } from "./turn-search.js";
import { at } from "./at.js";

/**
 * @typedef {import("../poker/types.js").Cents} Cents
 * @typedef {import("./cards.js").EncodedCard} EncodedCard
 * @typedef {import("./cards.js").SevenEncodedCards} SevenEncodedCards
 * @typedef {import("./features.js").EncodedState} EncodedState
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} Pressure
 * @typedef {{ weight: Float32Array, bias: Float32Array, rows: number, cols: number }} LinearLayer
 * @typedef {{ weight: Float32Array, bias: Float32Array, dim: number }} LayerNormLayer
 * @typedef {{ norm: LayerNormLayer, fc1: LinearLayer, fc2: LinearLayer }} ResBlockWeights
 * @typedef {object} DeepCfrModel
 * @property {"dcp"} kind
 * @property {number} iteration
 * @property {number} featureDim
 * @property {number} numActions
 * @property {number} hiddenDim
 * @property {number} cardEmbedDim
 * @property {number} numBlocks
 * @property {Float32Array} rankEmb
 * @property {Float32Array} suitEmb
 * @property {Float32Array} cardEmb
 * @property {LinearLayer} cardFc1
 * @property {LinearLayer} cardFc2
 * @property {LayerNormLayer} cardNorm
 * @property {LinearLayer} betFc1
 * @property {LinearLayer} betFc2
 * @property {LayerNormLayer} betNorm
 * @property {LinearLayer} fuse
 * @property {ResBlockWeights[]} blocks
 * @property {LayerNormLayer} outNorm
 * @property {LinearLayer} head
 * @typedef {DeepCfrModel | import("./rnad-model.js").RnadModel} BlueprintModel
 * @typedef {{ type: "fold", p: number } | { type: "call", p: number } | { type: "raise", to: Cents, p: number }} StrategyChoice
 * @typedef {{ id: number, strategy: StrategyChoice[], source: "blueprint" | "search" }} DecisionResponse
 */

const DCP_MAGIC = Buffer.from("DEEPCFR1", "ascii");
const DCP_FORMAT_VERSION = 1;
// Keep reading the prior 220-feature layout (missing only the trailing dealt-table-size feature)
// so deployed blueprints keep loading until a 221-feature blueprint replaces them.
const SUPPORTED_FEATURE_DIMS = new Set([
  NLHE_FEATURE_DIM - 1,
  NLHE_FEATURE_DIM,
]);
const FIXED_TENSOR_COUNT = 21;
const TENSORS_PER_BLOCK = 6;
const LAYER_NORM_EPS = 1e-5;
// Below 1 / NUM_ACTIONS, so the likeliest legal action always survives.
const PROB_CUTOFF = 0.12;
const SEARCH_PROB_CUTOFF = 1e-4;

/**
 * @param {number} featureDim
 * @param {number} numActions
 * @param {number} hiddenDim
 * @param {number} cardEmbedDim
 * @param {number} numBlocks
 * @returns {Array<{ name: string, shape: number[] }>}
 */
function expectedTensorSpecs(
  featureDim,
  numActions,
  hiddenDim,
  cardEmbedDim,
  numBlocks,
) {
  const cardOut = cardEmbedDim * 2;
  /** @type {Array<{ name: string, shape: number[] }>} */
  const specs = [
    { name: "card_branch.rank_emb.weight", shape: [14, cardEmbedDim] },
    { name: "card_branch.suit_emb.weight", shape: [5, cardEmbedDim] },
    { name: "card_branch.card_emb.weight", shape: [53, cardEmbedDim] },
    { name: "card_branch.fc1.weight", shape: [cardOut, cardEmbedDim * 4] },
    { name: "card_branch.fc1.bias", shape: [cardOut] },
    { name: "card_branch.fc2.weight", shape: [cardOut, cardOut] },
    { name: "card_branch.fc2.bias", shape: [cardOut] },
    { name: "card_branch.norm.weight", shape: [cardOut] },
    { name: "card_branch.norm.bias", shape: [cardOut] },
    { name: "bet_fc1.weight", shape: [hiddenDim, featureDim - 7] },
    { name: "bet_fc1.bias", shape: [hiddenDim] },
    { name: "bet_fc2.weight", shape: [hiddenDim, hiddenDim] },
    { name: "bet_fc2.bias", shape: [hiddenDim] },
    { name: "bet_norm.weight", shape: [hiddenDim] },
    { name: "bet_norm.bias", shape: [hiddenDim] },
    { name: "fuse.weight", shape: [hiddenDim, cardOut + hiddenDim] },
    { name: "fuse.bias", shape: [hiddenDim] },
  ];
  for (let i = 0; i < numBlocks; i += 1) {
    specs.push(
      { name: `blocks.${i}.norm.weight`, shape: [hiddenDim] },
      { name: `blocks.${i}.norm.bias`, shape: [hiddenDim] },
      { name: `blocks.${i}.fc1.weight`, shape: [hiddenDim, hiddenDim] },
      { name: `blocks.${i}.fc1.bias`, shape: [hiddenDim] },
      { name: `blocks.${i}.fc2.weight`, shape: [hiddenDim, hiddenDim] },
      { name: `blocks.${i}.fc2.bias`, shape: [hiddenDim] },
    );
  }
  specs.push(
    { name: "out_norm.weight", shape: [hiddenDim] },
    { name: "out_norm.bias", shape: [hiddenDim] },
    { name: "head.weight", shape: [numActions, hiddenDim] },
    { name: "head.bias", shape: [numActions] },
  );
  return specs;
}

/**
 * @param {unknown} value
 * @param {string} name
 * @param {number} min
 */
function parseIntField(value, name, min = 1) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min
  ) {
    throw new Error(`Invalid DCP header field ${name}`);
  }
  return value;
}

/**
 * @param {unknown[]} actual
 * @param {number[]} expected
 */
function shapesEqual(actual, expected) {
  return (
    actual.length === expected.length &&
    actual.every((dim, idx) => dim === expected[idx])
  );
}

/** @param {Buffer} raw */
function parseRawHeaderJson(raw) {
  if (raw.byteLength < 12) throw new Error("DCP file is truncated");
  if (!raw.subarray(0, 8).equals(DCP_MAGIC)) {
    throw new Error("Invalid DCP magic header");
  }
  const headerLen = raw.readUInt32LE(8);
  const headerEnd = 12 + headerLen;
  if (headerLen === 0 || headerEnd > raw.byteLength) {
    throw new Error("Invalid DCP header length");
  }
  /** @type {unknown} */
  const parsed = JSON.parse(raw.subarray(12, headerEnd).toString("utf8"));
  if (typeof parsed !== "object" || !parsed || Array.isArray(parsed)) {
    throw new Error("Invalid DCP header JSON");
  }
  const dataOffset = headerEnd + ((4 - (headerEnd % 4)) % 4);
  return {
    record: /** @type {Record<string, unknown>} */ (parsed),
    dataOffset,
  };
}

/** @param {Buffer} raw */
function parseHeader(raw) {
  const { record: h, dataOffset } = parseRawHeaderJson(raw);
  if (h.formatVersion !== DCP_FORMAT_VERSION) {
    throw new Error(
      `Unsupported DCP formatVersion: ${String(h.formatVersion)}`,
    );
  }
  if (h.dtype !== "float32") {
    throw new Error(`Unsupported DCP dtype: ${String(h.dtype)}`);
  }
  const featureDim = parseIntField(h.featureDim, "featureDim");
  const numActions = parseIntField(h.numActions, "numActions");
  if (!SUPPORTED_FEATURE_DIMS.has(featureDim) || numActions !== NUM_ACTIONS) {
    throw new Error(`Unsupported DCP interface (${featureDim}, ${numActions})`);
  }
  if (!Array.isArray(h.tensors)) throw new Error("Missing DCP tensor table");
  const numBlocks = parseIntField(h.numBlocks, "numBlocks");
  const expectedCount = FIXED_TENSOR_COUNT + numBlocks * TENSORS_PER_BLOCK;
  if (h.tensors.length !== expectedCount) {
    throw new Error(
      `DCP tensor count mismatch: got ${h.tensors.length}, expected ${expectedCount}`,
    );
  }
  return {
    iteration: parseIntField(h.iteration, "iteration", 0),
    featureDim,
    numActions,
    hiddenDim: parseIntField(h.hiddenDim, "hiddenDim"),
    cardEmbedDim: parseIntField(h.cardEmbedDim, "cardEmbedDim"),
    numBlocks,
    tensors: h.tensors,
    dataOffset,
  };
}

/**
 * @param {Buffer} raw
 * @param {DataView} view
 * @param {number} offset
 * @param {unknown} rawEntry
 * @param {{ name: string, shape: number[] }} spec
 */
function readSingleTensor(raw, view, offset, rawEntry, spec) {
  if (typeof rawEntry !== "object" || !rawEntry || Array.isArray(rawEntry)) {
    throw new Error(`Invalid DCP tensor entry for ${spec.name}`);
  }
  const rec = /** @type {Record<string, unknown>} */ (rawEntry);
  if (
    rec.name !== spec.name ||
    !Array.isArray(rec.shape) ||
    !shapesEqual(rec.shape, spec.shape)
  ) {
    throw new Error(`Unexpected DCP tensor metadata for ${spec.name}`);
  }
  const count = spec.shape.reduce((prod, d) => prod * d, 1);
  const bytes = count * 4;
  if (offset + bytes > raw.byteLength) {
    throw new Error(`DCP file truncated while reading ${spec.name}`);
  }
  const arr = new Float32Array(count);
  for (let j = 0; j < count; j += 1) {
    const val = view.getFloat32(offset + j * 4, true);
    if (!Number.isFinite(val)) {
      throw new Error(`Non-finite weight in DCP tensor ${spec.name}`);
    }
    arr[j] = val;
  }
  return { arr, nextOffset: offset + bytes };
}

/**
 * @param {Buffer} raw
 * @param {number} dataOffset
 * @param {unknown[]} rawTensors
 * @param {Array<{ name: string, shape: number[] }>} specs
 * @returns {Map<string, Float32Array>}
 */
function readTensors(raw, dataOffset, rawTensors, specs) {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let offset = dataOffset;
  /** @type {Map<string, Float32Array>} */
  const tensors = new Map();

  for (const [i, spec] of specs.entries()) {
    const { arr, nextOffset } = readSingleTensor(
      raw,
      view,
      offset,
      rawTensors[i],
      spec,
    );
    tensors.set(spec.name, arr);
    offset = nextOffset;
  }
  if (offset !== raw.byteLength) {
    throw new Error(
      `Unexpected trailing bytes in DCP file (${raw.byteLength - offset})`,
    );
  }
  return tensors;
}

/**
 * @param {Map<string, Float32Array>} map
 * @param {string} name
 */
function getTensor(map, name) {
  // The tensors were read by the same specs that name them here.
  return /** @type {Float32Array} */ (map.get(name));
}

/**
 * @param {Map<string, Float32Array>} map
 * @param {string} prefix
 * @param {number} rows
 * @param {number} cols
 * @returns {LinearLayer}
 */
function linearLayer(map, prefix, rows, cols) {
  return {
    weight: getTensor(map, `${prefix}.weight`),
    bias: getTensor(map, `${prefix}.bias`),
    rows,
    cols,
  };
}

/**
 * @param {Map<string, Float32Array>} map
 * @param {string} prefix
 * @param {number} dim
 * @returns {LayerNormLayer}
 */
function normLayer(map, prefix, dim) {
  return {
    weight: getTensor(map, `${prefix}.weight`),
    bias: getTensor(map, `${prefix}.bias`),
    dim,
  };
}

/**
 * @param {string} filePath
 * @returns {BlueprintModel}
 */
export function loadPolicyModel(filePath) {
  const raw = fs.readFileSync(filePath);
  if (isRnadBuffer(raw)) return loadRnadModelFromBuffer(raw);
  const header = parseHeader(raw);
  const specs = expectedTensorSpecs(
    header.featureDim,
    header.numActions,
    header.hiddenDim,
    header.cardEmbedDim,
    header.numBlocks,
  );
  const tensors = readTensors(raw, header.dataOffset, header.tensors, specs);
  const cardOut = header.cardEmbedDim * 2;
  /** @type {ResBlockWeights[]} */
  const blocks = [];
  for (let i = 0; i < header.numBlocks; i += 1) {
    blocks.push({
      norm: normLayer(tensors, `blocks.${i}.norm`, header.hiddenDim),
      fc1: linearLayer(
        tensors,
        `blocks.${i}.fc1`,
        header.hiddenDim,
        header.hiddenDim,
      ),
      fc2: linearLayer(
        tensors,
        `blocks.${i}.fc2`,
        header.hiddenDim,
        header.hiddenDim,
      ),
    });
  }

  return {
    kind: "dcp",
    iteration: header.iteration,
    featureDim: header.featureDim,
    numActions: header.numActions,
    hiddenDim: header.hiddenDim,
    cardEmbedDim: header.cardEmbedDim,
    numBlocks: header.numBlocks,
    rankEmb: getTensor(tensors, "card_branch.rank_emb.weight"),
    suitEmb: getTensor(tensors, "card_branch.suit_emb.weight"),
    cardEmb: getTensor(tensors, "card_branch.card_emb.weight"),
    cardFc1: linearLayer(
      tensors,
      "card_branch.fc1",
      cardOut,
      header.cardEmbedDim * 4,
    ),
    cardFc2: linearLayer(tensors, "card_branch.fc2", cardOut, cardOut),
    cardNorm: normLayer(tensors, "card_branch.norm", cardOut),
    betFc1: linearLayer(
      tensors,
      "bet_fc1",
      header.hiddenDim,
      header.featureDim - 7,
    ),
    betFc2: linearLayer(tensors, "bet_fc2", header.hiddenDim, header.hiddenDim),
    betNorm: normLayer(tensors, "bet_norm", header.hiddenDim),
    fuse: linearLayer(
      tensors,
      "fuse",
      header.hiddenDim,
      cardOut + header.hiddenDim,
    ),
    blocks,
    outNorm: normLayer(tensors, "out_norm", header.hiddenDim),
    head: linearLayer(tensors, "head", header.numActions, header.hiddenDim),
  };
}

/**
 * @param {Float32Array} out
 * @param {LinearLayer} layer
 * @param {Float32Array} input
 */
function applyLinear(out, layer, input) {
  const { weight, bias, rows, cols } = layer;
  for (let r = 0; r < rows; r += 1) {
    let sum = at(bias, r);
    const base = r * cols;
    for (let c = 0; c < cols; c += 1) {
      sum += at(weight, base + c) * at(input, c);
    }
    out[r] = sum;
  }
}

/** @param {Float32Array} vec */
function applySiluInPlace(vec) {
  for (let i = 0; i < vec.length; i += 1) {
    const x = at(vec, i);
    vec[i] = x / (1 + Math.exp(-x));
  }
}

/**
 * @param {Float32Array} out
 * @param {LayerNormLayer} layer
 * @param {Float32Array} input
 */
function applyLayerNorm(out, layer, input) {
  const { weight, bias, dim } = layer;
  let mean = 0;
  for (let i = 0; i < dim; i += 1) mean += at(input, i);
  mean /= dim;

  let variance = 0;
  for (let i = 0; i < dim; i += 1) {
    const d = at(input, i) - mean;
    variance += d * d;
  }
  const invStd = 1 / Math.sqrt(variance / dim + LAYER_NORM_EPS);
  for (let i = 0; i < dim; i += 1) {
    out[i] = (at(input, i) - mean) * invStd * at(weight, i) + at(bias, i);
  }
}

/**
 * @param {Float32Array} dst
 * @param {number} dstOffset
 * @param {DeepCfrModel} model
 * @param {EncodedCard} cardId
 */
function addCardEmbedding(dst, dstOffset, model, cardId) {
  const dim = model.cardEmbedDim;
  const absent = cardId === ABSENT_CARD;
  const rOff = (absent ? 13 : cardId >> 2) * dim;
  const sOff = (absent ? 4 : cardId & 3) * dim;
  const cOff = cardId * dim;
  for (let i = 0; i < dim; i += 1) {
    dst[dstOffset + i] =
      at(dst, dstOffset + i) +
      at(model.rankEmb, rOff + i) +
      at(model.suitEmb, sOff + i) +
      at(model.cardEmb, cOff + i);
  }
}

/**
 * @param {DeepCfrModel} model
 * @param {SevenEncodedCards} cards
 */
function forwardCardBranch(model, cards) {
  const dim = model.cardEmbedDim;
  const cat = new Float32Array(dim * 4);
  addCardEmbedding(cat, 0, model, cards[0]);
  addCardEmbedding(cat, 0, model, cards[1]);
  addCardEmbedding(cat, dim, model, cards[2]);
  addCardEmbedding(cat, dim, model, cards[3]);
  addCardEmbedding(cat, dim, model, cards[4]);
  addCardEmbedding(cat, dim * 2, model, cards[5]);
  addCardEmbedding(cat, dim * 3, model, cards[6]);

  const h1 = new Float32Array(dim * 2);
  const h2 = new Float32Array(dim * 2);
  applyLinear(h1, model.cardFc1, cat);
  applySiluInPlace(h1);
  applyLinear(h2, model.cardFc2, h1);
  applySiluInPlace(h2);
  for (let i = 0; i < h1.length; i += 1) h2[i] = at(h1, i) + at(h2, i);
  applyLayerNorm(h1, model.cardNorm, h2);
  return h1;
}

/**
 * @param {DeepCfrModel} model
 * @param {EncodedState} encoded
 */
function forwardLogits(model, encoded) {
  const cardOut = forwardCardBranch(model, encoded.cards);
  const b1 = new Float32Array(model.hiddenDim);
  const b2 = new Float32Array(model.hiddenDim);
  applyLinear(b1, model.betFc1, encoded.betFeatures);
  applySiluInPlace(b1);
  applyLinear(b2, model.betFc2, b1);
  applySiluInPlace(b2);
  for (let i = 0; i < b1.length; i += 1) b2[i] = at(b1, i) + at(b2, i);
  applyLayerNorm(b1, model.betNorm, b2);

  const fusedIn = new Float32Array(cardOut.length + b1.length);
  fusedIn.set(cardOut, 0);
  fusedIn.set(b1, cardOut.length);

  const h = new Float32Array(model.hiddenDim);
  const normBuf = new Float32Array(model.hiddenDim);
  const tmpBuf = new Float32Array(model.hiddenDim);
  applyLinear(h, model.fuse, fusedIn);
  applySiluInPlace(h);

  for (const blk of model.blocks) {
    applyLayerNorm(normBuf, blk.norm, h);
    applyLinear(tmpBuf, blk.fc1, normBuf);
    applySiluInPlace(tmpBuf);
    applyLinear(normBuf, blk.fc2, tmpBuf);
    for (let i = 0; i < h.length; i += 1) {
      h[i] = at(h, i) + at(normBuf, i);
    }
  }

  applyLayerNorm(normBuf, model.outNorm, h);
  const logits = new Float32Array(model.numActions);
  applyLinear(logits, model.head, normBuf);
  return logits;
}

/**
 * @param {Float32Array} logits
 * @param {boolean[]} legalMask
 */
function findMaxLegalLogit(logits, legalMask) {
  let maxLogit = -Infinity;
  for (let i = 0; i < logits.length; i += 1) {
    if (!legalMask[i]) continue;
    const v = at(logits, i);
    if (!Number.isFinite(v)) throw new Error("Non-finite model logit");
    if (v > maxLogit) maxLogit = v;
  }
  return maxLogit;
}

/**
 * @param {Float32Array} logits
 * @param {boolean[]} legalMask
 */
function maskedSoftmax(logits, legalMask) {
  const maxLogit = findMaxLegalLogit(logits, legalMask);
  const probs = new Float32Array(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i += 1) {
    if (!legalMask[i]) continue;
    const e = Math.exp(at(logits, i) - maxLogit);
    probs[i] = e;
    sum += e;
  }
  for (let i = 0; i < logits.length; i += 1) {
    if (legalMask[i]) probs[i] = at(probs, i) / sum;
  }
  return probs;
}

/**
 * @param {LegalAction} act
 * @param {number} prob
 * @param {StrategyChoice[]} choices
 * @param {Map<Cents, number>} raiseByTo
 */
function recordActionChoice(act, prob, choices, raiseByTo) {
  if (act.kind === "fold") choices.push({ type: "fold", p: prob });
  else if (act.kind === "checkCall") choices.push({ type: "call", p: prob });
  else raiseByTo.set(act.raiseTo, (raiseByTo.get(act.raiseTo) ?? 0) + prob);
}

/**
 * @param {LegalAction[]} legal
 * @param {Float32Array} probs
 * @param {number} cutoff
 * @returns {StrategyChoice[]}
 */
function buildStrategyChoices(legal, probs, cutoff) {
  /** @type {StrategyChoice[]} */
  const choices = [];
  /** @type {Map<Cents, number>} */
  const raiseByTo = new Map();

  for (const act of legal) {
    const p = at(probs, act.actionId);
    if (p >= cutoff) recordActionChoice(act, p, choices, raiseByTo);
  }
  for (const [to, p] of [...raiseByTo.entries()].sort((a, b) => a[0] - b[0])) {
    choices.push({ type: "raise", to, p });
  }
  const totalP = choices.reduce((sum, c) => sum + c.p, 0);
  return choices.map((c) => ({
    ...c,
    p: Math.round((c.p / totalP) * 1e6) / 1e6,
  }));
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Pressure} pressure */
function refinePostflopProbs(state, legal, pressure) {
  const info =
    identifyFlopSubgame(state) ??
    identifyTurnSubgame(state) ??
    identifyRiverSubgame(state);
  if (!info) return undefined;
  const { seats, actingSeat } = info;
  const preflopRanges =
    estimateHuPreflopLeafRanges(state) ??
    estimatePreflopRanges(state, seats, actingSeat, pressure);
  if (state.street === 1) return refineFlopProbs(state, legal, preflopRanges);
  const huFlopLeaf = estimateHuFlopLeafRanges(state, preflopRanges);
  if (state.street === 2) {
    return refineTurnProbs(state, legal, preflopRanges, huFlopLeaf);
  }
  const huTurnLeaf = estimateHuTurnLeafRanges(state, huFlopLeaf);
  return refineRiverProbs(state, legal, preflopRanges, huTurnLeaf);
}

/**
 * @param {BlueprintModel} model
 * @param {NLHEState} state
 * @param {boolean} isChipGame
 */
function requireGamePlayedBy(model, state, isChipGame) {
  if (model.kind === "rnad" && playsEveryGame(model)) return;
  if (state.numSeats > NUM_SEATS) {
    throw new Error(`the blueprint plays at most ${NUM_SEATS} seats`);
  }
  if (!isChipGame) throw new Error("the blueprint does not play for prizes");
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {Pressure} pressure @param {boolean} isChipGame */
function searchSubgame(state, legal, pressure, isChipGame) {
  if (state.street > 0) return refinePostflopProbs(state, legal, pressure);
  const probs = isChipGame ? refinePreflopProbs(state, legal) : undefined;
  return probs ? { legal, probs } : undefined;
}

/**
 * @param {BlueprintModel} model
 * @param {unknown} rawReq
 * @returns {DecisionResponse}
 */
export function decideRequest(model, rawReq) {
  const { id, state, pressure } = reconstructStateFromRequest(rawReq);
  const isChipGame = chipsKeepFaceValue(pressure);
  requireGamePlayedBy(model, state, isChipGame);
  const legal = computeLegalActions(state);
  const search = searchSubgame(state, legal, pressure, isChipGame);
  if (search) {
    return {
      id,
      strategy: buildStrategyChoices(
        search.legal,
        search.probs,
        SEARCH_PROB_CUTOFF,
      ),
      source: "search",
    };
  }
  const mask = new Array(NUM_ACTIONS).fill(false);
  for (const act of legal) mask[act.actionId] = true;
  const logits =
    model.kind === "rnad"
      ? forwardRnadPolicyLogits(model, state, legal, pressure)
      : forwardLogits(model, encodeState(state, legal));
  return {
    id,
    strategy: buildStrategyChoices(
      legal,
      maskedSoftmax(logits, mask),
      PROB_CUTOFF,
    ),
    source: "blueprint",
  };
}
