import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { loadRnadModelFromBuffer } from "../../../src/backend/deepcfr/rnad-model.js";
import { serveDecisions } from "../../../src/backend/deepcfr/serve-decisions.js";
import { encodeDcp } from "./fixtures.js";

const LAYER = "encoder.layers.0";
const TENSORS =
  `card_branch.rank_emb.weight:14,4 card_branch.suit_emb.weight:5,4 card_branch.card_emb.weight:53,4
  card_branch.fc1.weight:8,16 card_branch.fc1.bias:8 card_branch.fc2.weight:8,8 card_branch.fc2.bias:8
  card_branch.norm.weight:8 card_branch.norm.bias:8 state_proj.weight:16,110 state_proj.bias:16
  action_proj.weight:16,16 action_proj.bias:16 pos_emb:1,33,16 ${LAYER}.norm1.weight:16 ${LAYER}.norm1.bias:16
  ${LAYER}.self_attn.in_proj_weight:48,16 ${LAYER}.self_attn.in_proj_bias:48
  ${LAYER}.self_attn.out_proj.weight:16,16 ${LAYER}.self_attn.out_proj.bias:16 ${LAYER}.norm2.weight:16
  ${LAYER}.norm2.bias:16 ${LAYER}.linear1.weight:32,16 ${LAYER}.linear1.bias:32 ${LAYER}.linear2.weight:16,32
  ${LAYER}.linear2.bias:16 out_norm.weight:16 out_norm.bias:16 policy_head.weight:8,16 policy_head.bias:8
  value_head.weight:1,16 value_head.bias:1`
    .split(/\s+/)
    .map((spec) => spec.split(/[:,]/))
    .map(([name, ...dims]) => ({ name, shape: dims.map(Number) }));
const FORMAT = { formatVersion: 1, dtype: "float32", tensors: TENSORS };
const INPUTS = { stateFeatDim: 102, actionTokenDim: 16, maxActionSeq: 32 };
const SIZES = { dModel: 16, nhead: 2, numLayers: 1, cardEmbedDim: 4 };
const HEADER = { ...FORMAT, ...INPUTS, ...SIZES, numActions: 8, roundIdx: 7 };
const WEIGHTS = new Float32Array(5497).map((_, i) => Math.sin(i * i) / 2);

/** @param {object} [patch] */
function rnadFile(patch, weights = WEIGHTS) {
  const file = encodeDcp({ ...HEADER, ...patch }, Buffer.from(weights.buffer));
  file.write("RNAD0001");
  return file;
}
const VALID = rnadFile();

/** The same model with extra input columns for nine-seat tables and prize money. */
function everyGameFile() {
  /** @type {Record<string, number>} */
  const addedColumns = { "state_proj.weight": 33, "action_proj.weight": 3 };
  /** @type {number[]} */
  const weights = [];
  let offset = 0;
  const tensors = TENSORS.map(({ name, shape }) => {
    const [rows = 1, cols = 1, ...depth] = shape;
    const added = addedColumns[name] ?? 0;
    const width = [cols, ...depth].reduce((product, dim) => product * dim, 1);
    for (let row = 0; row < rows; row += 1, offset += width) {
      weights.push(...WEIGHTS.subarray(offset, offset + width));
      for (let i = 0; i < added; i += 1) weights.push(Math.sin(weights.length));
    }
    return added ? { name, shape: [rows, cols + added] } : { name, shape };
  });
  const inputs = { stateFeatDim: 135, actionTokenDim: 19 };
  return rnadFile({ ...inputs, tensors }, new Float32Array(weights));
}

/** @type {[string, Buffer, RegExp][]} */
const CORRUPTED = [
  ["another magic", Buffer.from("DEEPCFR1"), /an invalid magic header/],
  ["a header cut short", VALID.subarray(0, 10), /a truncated header/],
  ["another version", rnadFile({ formatVersion: 2 }), /formatVersion/],
  ["mixed inputs", rnadFile({ stateFeatDim: 135 }), /unsupported network inp/],
  ["half precision", rnadFile({ dtype: "float16" }), /unsupported dtype/],
  ["a textual size", rnadFile({ dModel: "16" }), /an invalid dModel/],
  ["a negative round", rnadFile({ roundIdx: -1 }), /an invalid roundIdx/],
  ["uneven heads", rnadFile({ nhead: 3 }), /nhead does not divide/],
  ["too few tensors", rnadFile({ numLayers: 2 }), /bad entry for encoder/],
  ["an extra tensor", rnadFile({ tensors: [...TENSORS, {}] }), /trailing data/],
  ["no tensor table", rnadFile({ tensors: {} }), /no tensor table/],
  ["resized cards", rnadFile({ cardEmbedDim: 5 }), /bad entry for card_/],
  ["weights cut short", VALID.subarray(0, -4), /data for value_head.bias/],
  ["a NaN weight", rnadFile({}, WEIGHTS.with(0, NaN)), /a non-finite weight/],
  ["extra data", Buffer.concat([VALID, Buffer.alloc(4)]), /trailing data/],
];

/** @param {string} text - fold, call or the amount raised to */
function parseActions(text) {
  return text
    .split(" ")
    .map((word) => (+word ? { type: "raise", to: +word } : { type: word }));
}

/**
 * @param {import("node:test").TestContext} t
 * @param {Buffer} file
 * @param {object[]} requests
 */
async function serveFrom(t, file, requests) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-rnad-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const blueprint = path.join(dir, "model.rnad");
  fs.writeFileSync(blueprint, file);
  const input = Readable.from(requests.map((r) => `${JSON.stringify(r)}\n`));
  const output = new PassThrough({ objectMode: true });
  const log = new PassThrough();
  serveDecisions(["serve", "--blueprint", blueprint], { input, output, log });
  return (await output.take(1 + requests.length).toArray()).map(String);
}

describe("bot engine RNaD transformer models", () => {
  for (const [what, file, error] of CORRUPTED) {
    it(`refuses a model file with ${what}`, () => {
      assert.throws(() => loadRnadModelFromBuffer(file), error);
    });
  }

  for (const [reach, file] of /** @type {const} */ ([
    ["six-seat", VALID],
    ["every-game", everyGameFile()],
  ])) {
    it(`serves the strategies PyTorch computes for six seats from a ${reach} model`, async (t) => {
      const stacks = [10000, 10000, 10000, 10000, 900, 10000];
      const hand = { button: 0, stacks, hole: ["Qs", "Qd"], board: [] };
      const board = ["Qh", "7c", "2d", "9s", "3h"];
      const calls = "call ".repeat(10);
      const river = parseActions(`call ${calls}200 ${calls}200 ${calls}700`);

      const answers = await serveFrom(t, file, [
        { ...hand, id: 1, seat: 3, actions: [] },
        { ...hand, id: 2, seat: 0, actions: parseActions("250 900 fold") },
        { ...hand, id: 3, seat: 1, board, actions: river },
      ]);

      assert.deepEqual(answers, [
        '{"ready":true,"infosets":7}\n',
        '{"id":1,"strategy":[{"type":"fold","p":0.391669},{"type":"raise","to":250,"p":0.283144},{"type":"raise","to":350,"p":0.325187}],"source":"blueprint"}\n',
        '{"id":2,"strategy":[{"type":"fold","p":0.406698},{"type":"call","p":0.182911},{"type":"raise","to":2160,"p":0.151069},{"type":"raise","to":10000,"p":0.259322}],"source":"blueprint"}\n',
        '{"id":3,"strategy":[{"type":"fold","p":0.450609},{"type":"raise","to":4440,"p":0.170188},{"type":"raise","to":7300,"p":0.379203}],"source":"blueprint"}\n',
      ]);
    });
  }

  it("serves the strategies PyTorch computes for nine seats", async (t) => {
    const stacks = [9000, 10000, 4000, 0, 10000, 700, 10000, 12000, 10000];
    const hand = { button: 0, stacks, hole: ["Qs", "Qd"], board: [] };

    const answers = await serveFrom(t, everyGameFile(), [
      { ...hand, id: 1, seat: 4, actions: [] },
      { ...hand, id: 2, seat: 7, actions: parseActions("250 fold 600") },
    ]);

    assert.deepEqual(answers.slice(1), [
      '{"id":1,"strategy":[{"type":"fold","p":0.444926},{"type":"raise","to":250,"p":0.215471},{"type":"raise","to":350,"p":0.339603}],"source":"blueprint"}\n',
      '{"id":2,"strategy":[{"type":"fold","p":0.393927},{"type":"call","p":0.293758},{"type":"raise","to":1440,"p":0.122469},{"type":"raise","to":12000,"p":0.189847}],"source":"blueprint"}\n',
    ]);
  });

  it("serves the strategies PyTorch computes for prize money", async (t) => {
    const stacks = [9000, 2000, 10000, 0, 0, 6000];
    const hand = { button: 0, stacks, hole: ["Qs", "Qd"], board: [] };
    const tournament = { prizes: [0.5, 0.3, 0.2], others: [3000, 8000] };

    const answers = await serveFrom(t, everyGameFile(), [
      { ...hand, id: 1, seat: 5, actions: [], tournament },
    ]);

    assert.equal(
      answers[1],
      '{"id":1,"strategy":[{"type":"fold","p":0.40811},{"type":"raise","to":250,"p":0.198961},{"type":"raise","to":350,"p":0.392928}],"source":"blueprint"}\n',
    );
  });

  it("searches for chips before the flop only at their face value", async (t) => {
    const preflop = {
      button: 0,
      stacks: [10000, 0, 0, 10000, 0, 0],
      seat: 0,
      hole: ["Qs", "Qd"],
      board: [],
      actions: [],
    };
    const river = {
      ...preflop,
      stacks: [10000, 10000, 10000, 0, 0, 0],
      seat: 1,
      board: ["Qh", "7c", "2d", "9s", "3h"],
      actions: parseActions("fold call call call call call call"),
    };
    const forTheTitle = { prizes: [0.6, 0.4], others: [] };
    const bubble = { prizes: [0.5, 0.49], others: [5000] };

    const answers = await serveFrom(t, everyGameFile(), [
      { ...preflop, id: 1 },
      { ...preflop, id: 2, tournament: forTheTitle },
      { ...preflop, id: 3, tournament: bubble },
      { ...river, id: 4, tournament: bubble },
    ]);

    assert.deepEqual(
      answers.slice(1).map((answer) => JSON.parse(answer).source),
      ["search", "search", "blueprint", "search"],
    );
  });
});
