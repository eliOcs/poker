import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NLHE_FEATURE_DIM } from "../../../src/backend/deepcfr/features.js";
import {
  decideRequest,
  loadPolicyModel,
} from "../../../src/backend/deepcfr/model.js";
import { encodeDcp, fillTensor, syntheticDcp } from "./fixtures.js";

/** @typedef {import("./fixtures.js").Dcp} Dcp */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-model-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** @param {Dcp} dcp */
function encoded({ header, payload }) {
  return encodeDcp(header, payload);
}

/**
 * @param {Buffer} file
 * @param {number} headerLength
 */
function withHeaderLength(file, headerLength) {
  file.writeUInt32LE(headerLength, 8);
  return file;
}

/** @param {Buffer} file */
function load(file) {
  const filePath = path.join(dir, "model.dcp");
  fs.writeFileSync(filePath, file);
  return loadPolicyModel(filePath);
}

/** @type {[string, (dcp: Dcp) => Buffer, RegExp][]} */
const CORRUPTED = [
  [
    "a file shorter than its header",
    () => Buffer.from("DEEPCFR1"),
    /DCP file is truncated/,
  ],
  [
    "an empty header",
    (dcp) => withHeaderLength(encoded(dcp), 0),
    /Invalid DCP header length/,
  ],
  [
    "a header longer than the file",
    (dcp) => withHeaderLength(encoded(dcp), 1e6),
    /Invalid DCP header length/,
  ],
  [
    "a header that is not an object",
    (dcp) => encodeDcp([], dcp.payload),
    /Invalid DCP header JSON/,
  ],
  [
    "another format version",
    (dcp) => encoded({ ...dcp, header: { ...dcp.header, formatVersion: 2 } }),
    /formatVersion: 2/,
  ],
  [
    "half-precision weights",
    (dcp) => encoded({ ...dcp, header: { ...dcp.header, dtype: "float16" } }),
    /dtype: float16/,
  ],
  [
    "an empty hidden layer",
    (dcp) => encoded({ ...dcp, header: { ...dcp.header, hiddenDim: 0 } }),
    /header field hiddenDim/,
  ],
  [
    "another set of actions",
    (dcp) => encoded({ ...dcp, header: { ...dcp.header, numActions: 9 } }),
    /Unsupported DCP interface/,
  ],
  [
    "an unsupported feature dimension",
    (dcp) =>
      encoded({
        ...dcp,
        header: { ...dcp.header, featureDim: NLHE_FEATURE_DIM - 2 },
      }),
    /Unsupported DCP interface/,
  ],
  [
    "no tensor table",
    (dcp) => {
      return encodeDcp({ ...dcp.header, tensors: undefined }, dcp.payload);
    },
    /Missing DCP tensor table/,
  ],
  [
    "more blocks than tensors",
    (dcp) => encoded({ ...dcp, header: { ...dcp.header, numBlocks: 2 } }),
    /tensor count mismatch/,
  ],
  [
    "a tensor entry that is not an object",
    (dcp) =>
      encodeDcp(
        { ...dcp.header, tensors: [null, ...dcp.header.tensors.slice(1)] },
        dcp.payload,
      ),
    /Invalid DCP tensor entry for card_branch.rank_emb.weight/,
  ],
  [
    "a tensor of the wrong shape",
    (dcp) => {
      dcp.header.tensors[0] = {
        ...dcp.header.tensors[0],
        name: "card_branch.rank_emb.weight",
        shape: [1],
      };
      return encoded(dcp);
    },
    /Unexpected DCP tensor metadata for card_branch.rank_emb.weight/,
  ],
  [
    "weights cut short",
    (dcp) => encoded({ ...dcp, payload: dcp.payload.subarray(0, -4) }),
    /truncated while reading head.bias/,
  ],
  [
    "a weight that is not a number",
    (dcp) => {
      fillTensor(dcp, "head.bias", Number.NaN);
      return encoded(dcp);
    },
    /Non-finite weight in DCP tensor head.bias/,
  ],
  [
    "bytes after the last tensor",
    (dcp) =>
      encoded({
        ...dcp,
        payload: Buffer.concat([dcp.payload, Buffer.alloc(4)]),
      }),
    /trailing bytes in DCP file \(4\)/,
  ],
];

describe("bot engine policy models", () => {
  for (const [what, corrupt, error] of CORRUPTED) {
    it(`refuses a model file with ${what}`, () => {
      assert.throws(() => load(corrupt(syntheticDcp())), error);
    });
  }

  it("refuses to answer when the network's output overflows", () => {
    const dcp = syntheticDcp();
    fillTensor(dcp, "out_norm.weight", 0);
    fillTensor(dcp, "out_norm.bias", 1);
    fillTensor(dcp, "head.weight", 3e38);
    const model = load(encoded(dcp));

    assert.throws(
      () =>
        decideRequest(() => model, {
          id: 1,
          button: 0,
          stacks: [10000, 10000, 10000, 10000, 10000, 10000],
          seat: 3,
          hole: ["As", "Kd"],
          board: [],
          actions: [],
        }),
      /Non-finite model logit/,
    );
  });

  it("loads a prior 220-feature blueprint by reading its prefix on heads-up requests", () => {
    const legacy = load(
      encoded(syntheticDcp({ featureDim: NLHE_FEATURE_DIM - 1 })),
    );
    const result = decideRequest(() => legacy, {
      id: 1,
      button: 0,
      stacks: [10000, 0, 10000, 0, 0, 0],
      seat: 0,
      hole: ["As", "Kd"],
      board: [],
      actions: [],
    });

    assert.equal(legacy.featureDim, NLHE_FEATURE_DIM - 1);
    assert.ok(result.strategy.length > 0);
  });

  it("keeps the rare raises a river search mixes in, but not its zero-probability fold", () => {
    const fold = { type: "fold" };
    const call = { type: "call" };
    const { source, strategy } = decideRequest(
      () => load(encoded(syntheticDcp())),
      {
        id: 1,
        button: 0,
        stacks: [10000, 10000, 10000, 10000, 10000, 10000],
        seat: 0,
        hole: ["Kd", "Ks"],
        board: ["Kc", "8d", "5s", "2c", "3h"],
        actions: [
          ...[fold, fold, fold, { type: "raise", to: 250 }, fold, call],
          ...[call, call, call, call],
          { type: "raise", to: 200 },
        ],
      },
    );

    assert.equal(source, "search");
    assert.ok(
      strategy.some(({ type, p }) => type === "raise" && p > 1e-3 && p < 0.12),
    );
    assert.ok(strategy.every(({ type }) => type !== "fold"));
    const total = strategy.reduce((sum, { p }) => sum + p, 0);
    assert.ok(Math.abs(total - 1) < 1e-5);
  });
});
