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
import { reconstructStateFromRequest } from "../../src/backend/deepcfr/request.js";
import { loadRiverRangeNet } from "../../src/backend/deepcfr/river-range-net.js";
import {
  RIVER_COMBOS,
  buildRiverCombos,
} from "../../src/backend/deepcfr/river-ranges.js";
import { evalRiverTerminal } from "../../src/backend/deepcfr/river-terminals.js";
import {
  NUM_ACTIONS,
  computeLegalActions,
} from "../../src/backend/deepcfr/state.js";
import { refineTurnProbs } from "../../src/backend/deepcfr/turn-search.js";

const SERVE_PATH = new URL(
  "../../src/backend/deepcfr/serve.js",
  import.meta.url,
).pathname;

/**
 * @typedef {[number, number, number, number, number, number, number, number]} EightBiases
 * @typedef {import("../../src/backend/poker/types.js").Cents} Cents
 * @typedef {import("../../src/backend/deepcfr/cards.js").CardId} CardId
 * @typedef {import("../../src/backend/deepcfr/model.js").StrategyChoice} StrategyChoice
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

  it("favors raising strong hands and folding air when facing an off-tree heads-up river overbet", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-river-"));
    tmpDirs.push(dir);
    const modelPath = path.join(dir, "uniform.dcp");
    writeSyntheticDcp(modelPath, { headBias: [0, 0, 0, 0, 0, 0, 0, 0] });
    const model = loadPolicyModel(modelPath);

    const preflopBtnOpenBbCall = [
      { type: "fold" },
      { type: "fold" },
      { type: "fold" },
      { type: "raise", to: 250 },
      { type: "fold" },
      { type: "call" },
    ];
    const checkedFlopAndTurn = [
      { type: "call" },
      { type: "call" },
      { type: "call" },
      { type: "call" },
    ];
    const riverOverbet = [{ type: "raise", to: 1100 }];
    const actions = [
      ...preflopBtnOpenBbCall,
      ...checkedFlopAndTurn,
      ...riverOverbet,
    ];

    const nutsResp = decideRequest(model, {
      id: 101,
      button: 0,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: 0,
      hole: ["As", "Ks"],
      board: ["Qs", "Js", "Ts", "2c", "3d"],
      actions,
    });
    assert.strictEqual(nutsResp.source, "search");
    assert.strictEqual(
      nutsResp.strategy.some((c) => c.type === "fold"),
      false,
      "royal flush facing a river bet should never fold",
    );
    const nutsRaiseP = nutsResp.strategy
      .filter((c) => c.type === "raise")
      .reduce((sum, c) => sum + c.p, 0);
    assert.ok(
      nutsRaiseP > 0.5,
      `expected nuts to raise often, got ${nutsRaiseP}`,
    );

    const airResp = decideRequest(model, {
      id: 102,
      button: 0,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: 0,
      hole: ["7c", "2d"],
      board: ["As", "Ks", "Qs", "Jc", "9h"],
      actions,
    });
    assert.strictEqual(airResp.source, "search");
    const airFoldP = airResp.strategy.find((c) => c.type === "fold")?.p ?? 0;
    assert.ok(
      airFoldP > 0.75,
      `expected 7-high air to fold vs 2x overbet, got ${airFoldP}`,
    );

    const airRepeat = decideRequest(model, {
      id: 102,
      button: 0,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: 0,
      hole: ["7c", "2d"],
      board: ["As", "Ks", "Qs", "Jc", "9h"],
      actions,
    });
    assert.deepStrictEqual(airRepeat, airResp);
  });

  it("refines 3-way rivers (post-fold and side pots), searches short-handed HU, and falls back on 4-way or pre-river all-ins", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-multiway-"));
    tmpDirs.push(dir);
    const modelPath = path.join(dir, "uniform.dcp");
    writeSyntheticDcp(modelPath, { headBias: [0, 0, 0, 0, 0, 0, 0, 0] });
    const model = loadPolicyModel(modelPath);

    const fold = { type: "fold" };
    const call = { type: "call" };
    const r = (/** @type {Cents} */ to) => ({ type: "raise", to });
    const rep = (/** @type {number} */ n, /** @type {object} */ a) =>
      Array(n).fill(a);
    const full = [10000, 10000, 10000, 10000, 10000, 10000];
    const toRiver = [...rep(3, fold), r(250), ...rep(8, call)];
    /** @param {Record<string, unknown>} req */
    const run = (req) =>
      decideRequest(model, {
        id: 103,
        button: 0,
        stacks: full,
        seat: 0,
        hole: ["As", "Ks"],
        board: ["Qs", "Js", "Ts", "2c", "3d"],
        actions: [...toRiver, r(1500), fold],
        ...req,
      });
    /** @param {StrategyChoice[]} s @param {StrategyChoice["type"]} t */
    const prob = (s, t) =>
      s.filter((c) => c.type === t).reduce((acc, c) => acc + c.p, 0);

    const nuts = run({});
    assert.strictEqual(nuts.source, "search");
    assert.strictEqual(prob(nuts.strategy, "fold"), 0);
    assert.ok(prob(nuts.strategy, "raise") > 0.5);

    const air = run({
      hole: ["7c", "2d"],
      board: ["As", "Ks", "Qs", "Jc", "9h"],
    });
    assert.strictEqual(air.source, "search");
    assert.ok(prob(air.strategy, "fold") > 0.75);

    const side = run({
      stacks: [10000, 350, 10000, 10000, 10000, 10000],
      actions: [...toRiver, r(100), r(600)],
    });
    assert.strictEqual(side.source, "search");
    assert.strictEqual(prob(side.strategy, "fold"), 0);

    const fourWay = [fold, fold, ...rep(12, call)];
    const preAllIn = [...rep(3, fold), r(250), ...rep(6, call)];
    assert.strictEqual(run({ seat: 1, actions: fourWay }).source, "blueprint");
    const preStacks = [10000, 250, 10000, 10000, 10000, 10000];
    assert.strictEqual(
      run({ stacks: preStacks, seat: 2, actions: preAllIn }).source,
      "blueprint",
    );
    const huStacks = [10000, 10000, 0, 0, 0, 0];
    assert.strictEqual(
      run({ stacks: huStacks, seat: 1, actions: rep(6, call) }).source,
      "search",
    );
  });

  it("awards a folded player's excess side-pot chips to the deeper live player even when the short stack wins the main pot", () => {
    const combos = buildRiverCombos([51, 47, 43, 36, 30], [20, 1]);
    const idx = (/** @type {CardId} */ a, /** @type {CardId} */ b) =>
      combos.c0.findIndex((c, i) => c === a && combos.c1[i] === b);
    const unit = (/** @type {number} */ i) => {
      const a = new Float32Array(RIVER_COMBOS);
      a[i] = 1;
      return a;
    };
    const [shortIdx, foldedIdx, deepIdx] = [idx(27, 35), idx(4, 9), idx(1, 20)];
    /** @type {[Float32Array, Float32Array, Float32Array]} */
    const reaches = [unit(shortIdx), unit(foldedIdx), unit(deepIdx)];
    /** @type {{ kind: "showdown", arity: 3, foldedPlayer: 1, contribs: [1, 2.5, 5] }} */
    const node = {
      kind: "showdown",
      arity: 3,
      foldedPlayer: 1,
      contribs: [1, 2.5, 5],
    };
    const out = new Float32Array(RIVER_COMBOS);
    evalRiverTerminal(out, node, reaches, 2, combos);
    assert.ok(Math.abs((out[deepIdx] ?? 0) - 0.5) < 1e-5);
    evalRiverTerminal(out, node, reaches, 0, combos);
    assert.ok(Math.abs((out[shortIdx] ?? 0) - 3.0) < 1e-5);
  });

  it("refines heads-up river decisions after off-tree pre-river limping and multi-raise streets", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-offtree-"));
    tmpDirs.push(dir);
    const modelPath = path.join(dir, "uniform.dcp");
    writeSyntheticDcp(modelPath, { headBias: [0, 0, 0, 0, 0, 0, 0, 0] });
    const model = loadPolicyModel(modelPath);

    const openLimpPreflop = [
      { type: "call" },
      { type: "fold" },
      { type: "fold" },
      { type: "fold" },
      { type: "fold" },
      { type: "call" },
    ];
    const fiveRaiseFlop = [
      { type: "raise", to: 100 },
      { type: "raise", to: 200 },
      { type: "raise", to: 300 },
      { type: "raise", to: 400 },
      { type: "raise", to: 500 },
      { type: "call" },
    ];
    const checkedTurn = [{ type: "call" }, { type: "call" }];

    const resp = decideRequest(model, {
      id: 104,
      button: 0,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: 2,
      hole: ["As", "Ad"],
      board: ["Ac", "Kd", "7h", "2s", "4c"],
      actions: [...openLimpPreflop, ...fiveRaiseFlop, ...checkedTurn],
    });
    assert.strictEqual(resp.source, "search");
    const total = resp.strategy.reduce((sum, c) => sum + c.p, 0);
    assert.ok(Math.abs(total - 1) < 1e-4);
    assert.ok(
      resp.strategy.some((c) => c.type === "raise"),
      "top set first to act on river should retain value betting actions",
    );
  });

  it("rejects truncated, invalid-magic, or non-finite river range weight files", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-rnet-"));
    tmpDirs.push(dir);

    const shortPath = path.join(dir, "short.bin");
    fs.writeFileSync(shortPath, Buffer.from("RNGEV1\0\0"));
    assert.throws(() => loadRiverRangeNet(shortPath), /size/);

    const validBytes = Buffer.alloc(8 + 3976 * 4);
    validBytes.write("RNGEV1\0\0", 0, "ascii");
    const validPath = path.join(dir, "valid.bin");
    fs.writeFileSync(validPath, validBytes);
    assert.doesNotThrow(() => loadRiverRangeNet(validPath));

    const badMagicPath = path.join(dir, "bad-magic.bin");
    const badMagic = Buffer.from(validBytes);
    badMagic.write("BADMAGIC", 0, "ascii");
    fs.writeFileSync(badMagicPath, badMagic);
    assert.throws(() => loadRiverRangeNet(badMagicPath), /magic/);

    const nanPath = path.join(dir, "nan.bin");
    const nanBytes = Buffer.from(validBytes);
    nanBytes.writeFloatLE(Number.NaN, 8);
    fs.writeFileSync(nanPath, nanBytes);
    assert.throws(() => loadRiverRangeNet(nanPath), /Non-finite/);
  });

  it("refines heads-up turn decisions without peeking at future river cards and falls back multiway", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-turn-"));
    tmpDirs.push(dir);
    const modelPath = path.join(dir, "uniform.dcp");
    writeSyntheticDcp(modelPath, { headBias: [0, 0, 0, 0, 0, 0, 0, 0] });
    const model = loadPolicyModel(modelPath);
    const [f, c] = [{ type: "fold" }, { type: "call" }];
    const r = (/** @type {Cents} */ to) => ({ type: "raise", to });
    const req = {
      id: 105,
      button: 0,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: 0,
      hole: ["As", "Ks"],
      board: ["Qs", "Js", "Ts", "2c"],
      actions: [f, f, f, r(250), f, c, c, c, r(1100)],
    };
    const nuts = decideRequest(model, req);
    assert.strictEqual(nuts.source, "search");
    assert.strictEqual(
      nuts.strategy.some((a) => a.type === "fold"),
      false,
    );
    const raiseP = nuts.strategy
      .filter((a) => a.type === "raise")
      .reduce((s, a) => s + a.p, 0);
    assert.ok(raiseP > 0.5);
    const air = decideRequest(model, {
      ...req,
      hole: ["7c", "2d"],
      board: ["As", "Ks", "Qs", "Jc"],
    });
    assert.strictEqual(air.source, "search");
    assert.ok((air.strategy.find((a) => a.type === "fold")?.p ?? 0) > 0.7);
    const { state } = reconstructStateFromRequest(req);
    const legal = computeLegalActions(state);
    const bp = new Float32Array(NUM_ACTIONS).fill(1 / legal.length);
    const [b0, b1, b2, b3] = state.board;
    assert.deepStrictEqual(
      refineTurnProbs({ ...state, board: [b0, b1, b2, b3, 5] }, legal, bp),
      refineTurnProbs({ ...state, board: [b0, b1, b2, b3, 33] }, legal, bp),
    );
    const mw = { ...req, seat: 1, actions: [f, f, f, r(250), c, c, c, c, c] };
    assert.strictEqual(decideRequest(model, mw).source, "blueprint");
  });
});
