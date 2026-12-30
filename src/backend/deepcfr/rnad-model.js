import { at, atF32 } from "./at.js";
import { ABSENT_CARD } from "./cards.js";
import { SEAT_FEAT_DIM, encodeSeats, encodeState } from "./features.js";
import { NUM_ACTIONS, NUM_SEATS, seatAtOffset, seatsOf } from "./state.js";
import { applyLayer, createMatrix } from "./matrix.js";

/**
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {Extract<import("./state.js").HandPhase, { kind: "active" }>} ActivePhase
 * @typedef {{ weight: Float32Array, bias: Float32Array }} Norm
 * @typedef {import("./matrix.js").Layer} Layer
 * @typedef {ReturnType<typeof loadRnadModelFromBuffer>} RnadModel
 */

const MAGIC = Buffer.from("RNAD0001", "ascii");
const FORMAT = {
  formatVersion: 1,
  dtype: "float32",
  numActions: NUM_ACTIONS,
  maxActionSeq: 32,
};
const SIX_MAX_INPUTS = { stateFeatDim: 102, actionTokenDim: 16 };
const EVERY_GAME_INPUTS = { stateFeatDim: 135, actionTokenDim: 19 };
const FULL_RING_FEAT_DIM = 15;
const FULL_RING_TOKEN_START = SIX_MAX_INPUTS.actionTokenDim;
const [BET_HISTORY_START, BET_HISTORY_END] = [87, 199];
const LAYER_NORM_EPS = 1e-5;
const ACTION_SLOTS = { fold: 10, call: 11, raise: 12, allIn: 13 };
const CARD_STREET_GROUPS = [0, 0, 1, 1, 1, 2, 3];

/** @param {Buffer} raw */
export function isRnadBuffer(raw) {
  return raw.subarray(0, MAGIC.byteLength).equals(MAGIC);
}

/** @param {boolean} valid @param {string} problem @returns {asserts valid} */
function check(valid, problem) {
  if (!valid) throw new Error(`RNAD file has ${problem}`);
}

/** @param {Buffer} raw */
function parseHeader(raw) {
  check(isRnadBuffer(raw), "an invalid magic header");
  const headerEnd = raw.byteLength < 12 ? Infinity : 12 + raw.readUInt32LE(8);
  check(headerEnd <= raw.byteLength, "a truncated header");
  /** @type {Record<string, unknown>} */
  const header = Object(JSON.parse(raw.toString("utf8", 12, headerEnd)));
  for (const [field, required] of Object.entries(FORMAT)) {
    check(header[field] === required, `an unsupported ${field}`);
  }
  return { header, dataOffset: Math.ceil(headerEnd / 4) * 4 };
}

/** @param {Record<string, unknown>} header */
function readInputs(header) {
  const inputs = [SIX_MAX_INPUTS, EVERY_GAME_INPUTS].find(
    ({ stateFeatDim, actionTokenDim }) =>
      header.stateFeatDim === stateFeatDim &&
      header.actionTokenDim === actionTokenDim,
  );
  if (!inputs) throw new Error("RNAD file has unsupported network inputs");
  return inputs;
}

/** @param {Record<string, unknown>} header @param {string} field */
function readInteger(header, field, min = 1) {
  const value = Number(header[field]);
  const isInteger = Number.isSafeInteger(header[field]);
  check(isInteger && value >= min, `an invalid ${field}`);
  return value;
}

/** @param {Buffer} raw @param {unknown[]} entries @param {number} dataOffset */
function createTensorReader(raw, entries, dataOffset) {
  const pending = entries.values();
  let offset = dataOffset;
  /** @param {string} name @param {number[]} shape */
  const take = (name, ...shape) => {
    const entry = JSON.stringify(pending.next().value);
    check(entry === JSON.stringify({ name, shape }), `bad entry for ${name}`);
    const start = offset;
    const length = shape.reduce((product, dim) => product * dim, 1);
    offset += length * 4;
    check(offset <= raw.byteLength, `truncated data for ${name}`);
    const values = new Float32Array(
      Uint8Array.from(raw.subarray(start, offset)).buffer,
    );
    check(values.every(Number.isFinite), `a non-finite weight in ${name}`);
    return values;
  };
  /** @param {string} prefix @param {number} dim */
  const takeNorm = (prefix, dim) => ({
    weight: take(`${prefix}weight`, dim),
    bias: take(`${prefix}bias`, dim),
  });
  /** @param {string} prefix @param {number} rows @param {number} cols */
  const takeLayer = (prefix, rows, cols) => ({
    weights: createMatrix(take(`${prefix}weight`, rows, cols), rows, cols),
    bias: take(`${prefix}bias`, rows),
  });
  const isExhausted = () =>
    offset === raw.byteLength && pending.next().done === true;
  return { take, takeNorm, takeLayer, isExhausted };
}

/** @param {Buffer} raw */
export function loadRnadModelFromBuffer(raw) {
  const { header, dataOffset } = parseHeader(raw);
  const { stateFeatDim, actionTokenDim } = readInputs(header);
  const dModel = readInteger(header, "dModel");
  const headDim = dModel / readInteger(header, "nhead");
  check(Number.isInteger(headDim), "a dModel that nhead does not divide");
  const cardDim = readInteger(header, "cardEmbedDim");
  const cardOut = cardDim * 2;
  const numLayers = readInteger(header, "numLayers");
  const { tensors } = header;
  check(Array.isArray(tensors), "no tensor table");
  const reader = createTensorReader(raw, tensors, dataOffset);
  const { take, takeNorm, takeLayer } = reader;
  // Properties are read in file order.
  const model = {
    kind: /** @type {const} */ ("rnad"),
    iteration: readInteger(header, "roundIdx", 0),
    stateFeatDim,
    actionTokenDim,
    dModel,
    headDim,
    cardDim,
    rankEmb: take("card_branch.rank_emb.weight", 14, cardDim),
    suitEmb: take("card_branch.suit_emb.weight", 5, cardDim),
    cardEmb: take("card_branch.card_emb.weight", 53, cardDim),
    cardFc1: takeLayer("card_branch.fc1.", cardOut, cardDim * 4),
    cardFc2: takeLayer("card_branch.fc2.", cardOut, cardOut),
    cardNorm: takeNorm("card_branch.norm.", cardOut),
    stateProj: takeLayer("state_proj.", dModel, stateFeatDim + cardOut),
    actionProj: takeLayer("action_proj.", dModel, actionTokenDim),
    posEmb: take("pos_emb", 1, FORMAT.maxActionSeq + 1, dModel),
    layers: Array.from({ length: numLayers }, (_, i) => {
      const layer = `encoder.layers.${i}`;
      return {
        norm1: takeNorm(`${layer}.norm1.`, dModel),
        inProj: takeLayer(`${layer}.self_attn.in_proj_`, dModel * 3, dModel),
        outProj: takeLayer(`${layer}.self_attn.out_proj.`, dModel, dModel),
        norm2: takeNorm(`${layer}.norm2.`, dModel),
        linear1: takeLayer(`${layer}.linear1.`, dModel * 2, dModel),
        linear2: takeLayer(`${layer}.linear2.`, dModel, dModel * 2),
      };
    }),
    outNorm: takeNorm("out_norm.", dModel),
    policyHead: takeLayer("policy_head.", NUM_ACTIONS, dModel),
  };
  takeLayer("value_head.", 1, dModel);
  check(reader.isExhausted(), "trailing data");
  return model;
}

/** @param {Layer} layer @param {Float32Array} input @param {Float32Array} [residual] */
function applyToRows(layer, input, residual) {
  const { rows, cols } = layer.weights;
  const count = input.length / cols;
  const out = new Float32Array(count * rows);
  for (let i = 0; i < count; i += 1) {
    const row = input.subarray(i * cols, (i + 1) * cols);
    const skip = residual?.subarray(i * rows);
    applyLayer(out.subarray(i * rows), layer, row, { skip });
  }
  return out;
}

/** @param {Norm} layer @param {Float32Array} input */
function normalizeRows({ weight, bias }, input) {
  const dim = weight.length;
  const out = new Float32Array(input.length);
  for (let start = 0; start < input.length; start += dim) {
    const row = input.subarray(start, start + dim);
    const mean = row.reduce((sum, x) => sum + x, 0) / dim;
    const variance = row.reduce((sum, x) => sum + (x - mean) ** 2, 0) / dim;
    const scale = 1 / Math.sqrt(variance + LAYER_NORM_EPS);
    for (const [i, x] of row.entries()) {
      out[start + i] = (x - mean) * scale * atF32(weight, i) + atF32(bias, i);
    }
  }
  return out;
}

/** @param {number} x */
const silu = (x) => x / (1 + Math.exp(-x));

/** @param {number} x */
function gelu(x) {
  // erfc(z) for z >= 0 by Abramowitz & Stegun 7.1.26.
  const z = Math.abs(x) * Math.SQRT1_2;
  const t = 1 / (1 + 0.3275911 * z);
  let poly = 1.061405429;
  for (const c of [-1.453152027, 1.421413741, -0.284496736, 0.254829592]) {
    poly = poly * t + c;
  }
  const tail = 0.5 * poly * t * Math.exp(-z * z);
  return x * (x < 0 ? tail : 1 - tail);
}

/** @param {RnadModel} model @param {import("./cards.js").SevenEncodedCards} cards */
function forwardCardBranch(model, cards) {
  const { cardDim: dim, rankEmb, suitEmb, cardEmb } = model;
  const streets = new Float32Array(dim * 4);
  for (const [i, card] of cards.entries()) {
    const [rank, suit] = card === ABSENT_CARD ? [13, 4] : [card >> 2, card & 3];
    const street = streets.subarray(at(CARD_STREET_GROUPS, i) * dim);
    for (let d = 0; d < dim; d += 1) {
      street[d] =
        atF32(street, d) +
        atF32(rankEmb, rank * dim + d) +
        atF32(suitEmb, suit * dim + d) +
        atF32(cardEmb, card * dim + d);
    }
  }
  const hidden = applyToRows(model.cardFc1, streets).map(silu);
  const update = applyToRows(model.cardFc2, hidden).map(silu);
  const sum = hidden.map((h, i) => h + atF32(update, i));
  return normalizeRows(model.cardNorm, sum);
}

/** @param {NLHEState} state @param {number} tokenDim */
function encodeActionTokens(state, tokenDim) {
  const { phase, history } = state;
  // encodeState already relies on a seat being due to act.
  const { actingSeat } = /** @type {ActivePhase} */ (phase);
  const recent = history.slice(-FORMAT.maxActionSeq);
  const tokens = new Float32Array(recent.length * tokenDim);
  for (const [i, { seat, street, action }] of recent.entries()) {
    const token = tokens.subarray(i * tokenDim);
    const offset = seatAtOffset(state, seat - actingSeat);
    token[
      offset < NUM_SEATS ? offset : FULL_RING_TOKEN_START + offset - NUM_SEATS
    ] = 1;
    token[NUM_SEATS + street] = 1;
    const isAllIn = action.kind === "raise" && action.isAllIn;
    token[ACTION_SLOTS[isAllIn ? "allIn" : action.kind]] = 1;
    if (action.kind !== "fold") {
      token[14] = Math.log1p(action.amountBb) / 5;
      token[15] = Math.min(action.potRatio, 4) / 4;
    }
  }
  return tokens;
}

/** @param {NLHEState} state */
function encodeFullRingSeats(state) {
  const { actingSeat } = /** @type {ActivePhase} */ (state.phase);
  const position = seatAtOffset(state, actingSeat - state.button);
  const isAtPosition = [6, 7, 8].map((seat) => Number(seat === position));
  const seats = encodeSeats(state, actingSeat);
  return [...isAtPosition, ...seats.slice(NUM_SEATS * SEAT_FEAT_DIM)];
}

/** @param {NLHEState} state @param {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} pressure */
function encodePressure(state, pressure) {
  const { actingSeat } = /** @type {ActivePhase} */ (state.phase);
  return seatsOf(state).flatMap((offset) => {
    const { loss, gain } = pressure[seatAtOffset(state, actingSeat + offset)];
    return [loss, gain];
  });
}

/** @param {Float32Array} scores */
export function softmax(scores) {
  const max = Math.max(...scores);
  const exps = scores.map((score) => Math.exp(score - max));
  const total = exps.reduce((sum, x) => sum + x, 0);
  return exps.map((x) => x / total);
}

/** @param {Float32Array} qkv - Each row holds one token's query, key and value, dModel wide each @param {number} asked - How many of the first tokens attend @param {RnadModel} model */
function attend(qkv, asked, { dModel, headDim }) {
  const out = new Float32Array(asked * dModel);
  for (let i = 0; i < out.length; i += headDim) {
    const head = i % dModel;
    const query = qkv.subarray(3 * i - 2 * head).subarray(0, headDim);
    const scores = new Float32Array(qkv.length / (3 * dModel)).map((_, j) => {
      const key = qkv.subarray((3 * j + 1) * dModel + head);
      const dot = query.reduce((sum, q, d) => sum + q * atF32(key, d), 0);
      return dot / Math.sqrt(headDim);
    });
    for (const [j, share] of softmax(scores).entries()) {
      const value = qkv.subarray((3 * j + 2) * dModel + head);
      for (let d = 0; d < headDim; d += 1) {
        out[i + d] = atF32(out, i + d) + share * atF32(value, d);
      }
    }
  }
  return out;
}

/** @param {Float32Array} head @param {Float32Array} tail */
function concat(head, tail) {
  const joined = new Float32Array(head.length + tail.length);
  joined.set(head);
  joined.set(tail, head.length);
  return joined;
}

/** @param {RnadModel["layers"][number]} layer @param {Float32Array} x */
function projectTokens({ norm1, inProj }, x) {
  return applyToRows(inProj, normalizeRows(norm1, x));
}

/**
 * The part of a decision that no hole card changes.
 * @param {RnadModel} model
 * @param {NLHEState} state
 */
export function encodeHistory(model, state) {
  const { actionProj, actionTokenDim, dModel, posEmb, layers } = model;
  const tokens = applyToRows(
    actionProj,
    encodeActionTokens(state, actionTokenDim),
  ).map((value, i) => value + atF32(posEmb, dModel + i));
  return { tokens, qkv: projectTokens(at(layers, 0), tokens) };
}

/** @param {RnadModel} model */
export function playsEveryGame(model) {
  return model.stateFeatDim > SIX_MAX_INPUTS.stateFeatDim;
}

/**
 * @param {RnadModel} model
 * @param {NLHEState} state
 * @param {import("./state.js").LegalAction[]} legal
 * @param {import("./state.js").PerSeat<import("./prize-money.js").PrizePressure>} pressure
 * @param {ReturnType<typeof encodeHistory>} [history] - Shared by all hands at the same decision
 */
export function forwardRnadPolicyLogits(
  model,
  state,
  legal,
  pressure,
  history = encodeHistory(model, state),
) {
  const { cards, betFeatures } = encodeState(state, legal);
  const cardFeatures = forwardCardBranch(model, cards);
  const stateInput = new Float32Array(cardFeatures.length + model.stateFeatDim);
  stateInput.set(cardFeatures);
  stateInput.set(
    [
      ...betFeatures.subarray(0, BET_HISTORY_START),
      ...betFeatures.subarray(BET_HISTORY_END),
    ],
    cardFeatures.length,
  );
  if (playsEveryGame(model)) {
    const added = cardFeatures.length + SIX_MAX_INPUTS.stateFeatDim;
    stateInput.set(encodeFullRingSeats(state), added);
    stateInput.set(encodePressure(state, pressure), added + FULL_RING_FEAT_DIM);
  }
  const stateToken = applyToRows(model.stateProj, stateInput).map(
    (value, i) => gelu(value) + atF32(model.posEmb, i),
  );
  let x = concat(stateToken, history.tokens);
  for (const [i, layer] of model.layers.entries()) {
    const { outProj, norm2, linear1, linear2 } = layer;
    // Only the state token leaves the last layer.
    const asked = i === model.layers.length - 1 ? 1 : x.length / model.dModel;
    const qkv =
      i === 0
        ? concat(projectTokens(layer, stateToken), history.qkv)
        : projectTokens(layer, x);
    const attended = attend(qkv, asked, model);
    x = applyToRows(outProj, attended, x);
    const hidden = applyToRows(linear1, normalizeRows(norm2, x)).map(gelu);
    x = applyToRows(linear2, hidden, x);
  }
  const summary = normalizeRows(model.outNorm, x.subarray(0, model.dModel));
  return applyToRows(model.policyHead, summary);
}
