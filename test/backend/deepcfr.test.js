import { describe, it, afterEach } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createBotEngine } from "../../src/backend/bot-engine.js";
import { NLHE_FEATURE_DIM } from "../../src/backend/deepcfr/features.js";
import {
  decideRequest,
  loadPolicyModel,
} from "../../src/backend/deepcfr/model.js";

const SERVE_PATH = new URL(
  "../../src/backend/deepcfr/serve.js",
  import.meta.url,
).pathname;

/**
 * @typedef {[number, number, number, number, number, number, number, number]} EightBiases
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

/**
 * @param {string} outPath
 * @param {{ hiddenDim?: number, cardEmbedDim?: number, numBlocks?: number, iteration?: number, headBias?: EightBiases }} [opts]
 */
function writeSyntheticDcp(
  outPath,
  {
    hiddenDim = 16,
    cardEmbedDim = 8,
    numBlocks = 1,
    iteration = 7,
    headBias,
  } = {},
) {
  const featureDim = NLHE_FEATURE_DIM;
  const numActions = 8;
  const cardOut = cardEmbedDim * 2;
  /** @type {Array<{ name: string, shape: number[] }>} */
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
    { name: "head.weight", shape: [numActions, hiddenDim] },
    { name: "head.bias", shape: [numActions] },
  );

  const header = Buffer.from(
    JSON.stringify({
      formatVersion: 1,
      dtype: "float32",
      iteration,
      featureDim,
      numActions,
      hiddenDim,
      cardEmbedDim,
      numBlocks,
      tensors,
    }),
    "utf8",
  );
  const magic = Buffer.from("DEEPCFR1", "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(header.byteLength, 0);
  const padLen = (4 - ((magic.byteLength + 4 + header.byteLength) % 4)) % 4;
  const pad = Buffer.alloc(padLen);

  const totalFloats = tensors.reduce(
    (sum, t) => sum + t.shape.reduce((p, d) => p * d, 1),
    0,
  );
  const payload = buildSyntheticPayload(totalFloats, headBias);

  fs.writeFileSync(
    outPath,
    Buffer.concat([magic, lenBuf, header, pad, payload]),
  );
}

/** @param {() => boolean} condition */
async function waitFor(condition) {
  for (let i = 0; i < 500 && !condition(); i += 1) await delay(10);
  assert.ok(condition(), "condition was never met");
}

describe("Node Deep CFR inference engine", () => {
  /** @type {string[]} */
  const tmpDirs = [];
  /** @type {import("../../src/backend/bot-engine.js").BotEngine | undefined} */
  let engine;

  afterEach(() => {
    engine?.close();
    engine = undefined;
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles variable stacks and arbitrary off-tree human bets", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-test-"));
    tmpDirs.push(dir);
    const modelPath = path.join(dir, "test.dcp");
    writeSyntheticDcp(modelPath);

    const model = loadPolicyModel(modelPath);
    const resp = decideRequest(model, {
      id: 42,
      button: 0,
      stacks: [15000, 3500, 22000, 8000, 10000, 5000],
      seat: 0,
      hole: ["As", "Kd"],
      board: ["Ah", "7c", "2d"],
      actions: [
        { type: "raise", to: 275 },
        { type: "fold" },
        { type: "fold" },
        { type: "call" },
        { type: "fold" },
        { type: "call" },
        { type: "call" },
        { type: "raise", to: 413 },
      ],
    });

    assert.strictEqual(resp.id, 42);
    assert.strictEqual(resp.source, "blueprint");
    assert.ok(resp.strategy.length > 0);
    const probSum = resp.strategy.reduce((sum, c) => sum + c.p, 0);
    assert.ok(Math.abs(probSum - 1) < 1e-3);
  });

  it("rejects mismatched board lengths and corrupted DCP files", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-bad-"));
    tmpDirs.push(dir);
    const badPath = path.join(dir, "bad.dcp");
    fs.writeFileSync(badPath, Buffer.from("NOT_A_DCP_FILE"));
    assert.throws(() => loadPolicyModel(badPath), /magic header/);

    const goodPath = path.join(dir, "good.dcp");
    writeSyntheticDcp(goodPath);
    const model = loadPolicyModel(goodPath);
    assert.throws(
      () =>
        decideRequest(model, {
          id: 1,
          button: 0,
          stacks: [10000, 10000, 10000, 10000, 10000, 10000],
          seat: 3,
          hole: ["As", "Kd"],
          board: ["Ah", "7c", "2d"],
          actions: [],
        }),
      /board length/,
    );
  });

  it("answers decisions over the BotEngine stdio JSON-lines protocol", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-serve-"));
    tmpDirs.push(dir);
    const modelPath = path.join(dir, "serve.dcp");
    writeSyntheticDcp(modelPath);

    engine = createBotEngine({
      command: SERVE_PATH,
      args: ["serve", "--blueprint", modelPath],
    });
    await waitFor(() => engine?.isReady() === true);

    const decision = await engine.decide({
      button: 0,
      stacks: [10000, 6000, 14000, 10000, 8000, 12000],
      seat: 3,
      hole: ["Ah", "Kh"],
      board: [],
      actions: [],
    });

    assert.strictEqual(decision.source, "blueprint");
    assert.ok(decision.strategy.length > 0);
    const total = decision.strategy.reduce((sum, c) => sum + c.p, 0);
    assert.ok(Math.abs(total - 1) < 1e-3);
  });

  it("prunes low-probability softmax tails and renormalizes surviving actions", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-prune-"));
    tmpDirs.push(dir);
    const modelPath = path.join(dir, "prune.dcp");
    writeSyntheticDcp(modelPath, {
      headBias: [3.0, 2.0, -2.0, -3.0, -4.0, -5.0, -5.0, -6.0],
    });

    const model = loadPolicyModel(modelPath);
    const resp = decideRequest(model, {
      id: 9,
      button: 0,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: 1,
      hole: ["4s", "9c"],
      board: [],
      actions: [
        { type: "fold" },
        { type: "fold" },
        { type: "fold" },
        { type: "fold" },
      ],
    });

    const types = resp.strategy.map((c) => c.type);
    assert.deepStrictEqual(types, ["fold", "call"]);
    const total = resp.strategy.reduce((sum, c) => sum + c.p, 0);
    assert.ok(Math.abs(total - 1) < 1e-5);
  });
});
