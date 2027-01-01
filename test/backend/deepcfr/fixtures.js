import fs from "node:fs";
import { NLHE_FEATURE_DIM } from "../../../src/backend/deepcfr/features.js";
import { estimatePreflopRanges } from "../../../src/backend/deepcfr/preflop-ranges.js";
import { prizePressure } from "../../../src/backend/deepcfr/prize-money.js";

/**
 * @typedef {[number, number, number, number, number, number, number, number]} EightBiases
 * @typedef {{ name: string, shape: number[] }} TensorSpec
 * @typedef {{ header: Record<string, unknown> & { tensors: TensorSpec[] }, payload: Buffer }} Dcp
 */

/**
 * @param {number} totalFloats
 * @param {EightBiases | undefined} headBias
 */
function buildSyntheticPayload(totalFloats, headBias) {
  const payload = Buffer.alloc(totalFloats * 4);
  if (headBias) {
    const biasOffset = (totalFloats - headBias.length) * 4;
    for (const [i, bias] of headBias.entries()) {
      payload.writeFloatLE(bias, biasOffset + i * 4);
    }
    return payload;
  }
  for (let i = 0; i < totalFloats; i += 1) {
    payload.writeFloatLE(((i % 19) - 9) * 0.01, i * 4);
  }
  return payload;
}

/** @param {TensorSpec} tensor */
function floatCount(tensor) {
  return tensor.shape.reduce((product, dim) => product * dim, 1);
}

/**
 * @param {number} hiddenDim
 * @param {number} cardEmbedDim
 * @param {number} numBlocks
 * @param {number} featureDim
 * @returns {TensorSpec[]}
 */
function tensorSpecs(hiddenDim, cardEmbedDim, numBlocks, featureDim) {
  const cardOut = cardEmbedDim * 2;
  /** @type {TensorSpec[]} */
  const tensors = [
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
    tensors.push(
      { name: `blocks.${i}.norm.weight`, shape: [hiddenDim] },
      { name: `blocks.${i}.norm.bias`, shape: [hiddenDim] },
      { name: `blocks.${i}.fc1.weight`, shape: [hiddenDim, hiddenDim] },
      { name: `blocks.${i}.fc1.bias`, shape: [hiddenDim] },
      { name: `blocks.${i}.fc2.weight`, shape: [hiddenDim, hiddenDim] },
      { name: `blocks.${i}.fc2.bias`, shape: [hiddenDim] },
    );
  }
  tensors.push(
    { name: "out_norm.weight", shape: [hiddenDim] },
    { name: "out_norm.bias", shape: [hiddenDim] },
    { name: "head.weight", shape: [8, hiddenDim] },
    { name: "head.bias", shape: [8] },
  );
  return tensors;
}

/**
 * A small policy network in the DCP layout the engine loads.
 * @param {{ hiddenDim?: number, cardEmbedDim?: number, numBlocks?: number, iteration?: number, featureDim?: number, headBias?: EightBiases }} [opts]
 * @returns {Dcp}
 */
export function syntheticDcp({
  hiddenDim = 16,
  cardEmbedDim = 8,
  numBlocks = 1,
  iteration = 7,
  featureDim = NLHE_FEATURE_DIM,
  headBias,
} = {}) {
  const tensors = tensorSpecs(hiddenDim, cardEmbedDim, numBlocks, featureDim);
  const totalFloats = tensors.reduce((sum, t) => sum + floatCount(t), 0);
  return {
    header: {
      formatVersion: 1,
      dtype: "float32",
      iteration,
      featureDim,
      numActions: 8,
      hiddenDim,
      cardEmbedDim,
      numBlocks,
      tensors,
    },
    payload: buildSyntheticPayload(totalFloats, headBias),
  };
}

/**
 * @param {Dcp} dcp
 * @param {string} name
 * @param {number} value
 */
export function fillTensor({ header, payload }, name, value) {
  let offset = 0;
  for (const tensor of header.tensors) {
    const count = floatCount(tensor);
    if (tensor.name === name) {
      for (let i = 0; i < count; i += 1) {
        payload.writeFloatLE(value, (offset + i) * 4);
      }
      return;
    }
    offset += count;
  }
  throw new Error(`No tensor ${name}`);
}

/**
 * @param {Record<string, unknown> | unknown[]} header - an array for a malformed file
 * @param {Buffer} payload
 */
export function encodeDcp(header, payload) {
  const json = Buffer.from(JSON.stringify(header), "utf8");
  const magic = Buffer.from("DEEPCFR1", "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(json.byteLength, 0);
  const pad = Buffer.alloc(
    (4 - ((magic.byteLength + 4 + json.byteLength) % 4)) % 4,
  );
  return Buffer.concat([magic, length, json, pad, payload]);
}

/**
 * @param {string} outPath
 * @param {Parameters<typeof syntheticDcp>[0]} [opts]
 */
export function writeSyntheticDcp(outPath, opts) {
  const { header, payload } = syntheticDcp(opts);
  fs.writeFileSync(outPath, encodeDcp(header, payload));
}

/**
 * What the player to act in a cash game assumes the others brought to the flop.
 * @param {import("../../../src/backend/deepcfr/state.js").NLHEState} state
 * @param {import("../../../src/backend/deepcfr/river-ranges.js").EntrySeats} seats
 */
export function assumedPreflopRanges(state, seats) {
  const { actingSeat } =
    /** @type {Extract<typeof state.phase, { kind: "active" }>} */ (
      state.phase
    );
  const pressure = prizePressure(state.initialStacks, undefined);
  const stakes = { pressure, tournament: undefined };
  return estimatePreflopRanges(state, seats, actingSeat, stakes);
}
