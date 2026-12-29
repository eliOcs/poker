import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  estimateDistilledLikelihoods,
  loadRiverRangeNet,
} from "../../../src/backend/deepcfr/river-range-net.js";
import { buildRiverCombos } from "../../../src/backend/deepcfr/river-ranges.js";

const RANGE_NET_FLOATS = 3976;
const LARGEST_ACCEPTED_WEIGHT = 1000;
const BUTTON = 0;
const BIG_BLIND = 2;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-range-net-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** @param {number} weight */
function rangeNetWithEveryWeight(weight) {
  const bytes = Buffer.alloc(8 + RANGE_NET_FLOATS * 4);
  bytes.write("RNGEV1\0\0", 0, "ascii");
  for (let i = 0; i < RANGE_NET_FLOATS; i += 1) {
    bytes.writeFloatLE(weight, 8 + i * 4);
  }
  const filePath = path.join(dir, "range-net.bin");
  fs.writeFileSync(filePath, bytes);
  return loadRiverRangeNet(filePath);
}

describe("bot engine distilled ranges", () => {
  it("keeps ranges finite when the largest accepted weights push logits past float32 precision", () => {
    const { state } = reconstructStateFromRequest({
      id: 1,
      button: BUTTON,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: BIG_BLIND,
      hole: ["As", "Kd"],
      board: ["2c", "7d", "9h", "Js", "Kc"],
      actions: [
        { type: "fold" },
        { type: "fold" },
        { type: "fold" },
        { type: "raise", to: 250 },
        { type: "fold" },
        { type: "call" },
        { type: "call" },
        { type: "raise", to: 300 },
        { type: "call" },
        { type: "call" },
        { type: "call" },
      ],
    });
    const combos = buildRiverCombos(state.board, state.hole[BIG_BLIND]);

    const ranges = estimateDistilledLikelihoods(
      state,
      combos,
      [BIG_BLIND, BUTTON],
      { from: 0, until: 3 },
      rangeNetWithEveryWeight(LARGEST_ACCEPTED_WEIGHT),
    );

    for (const range of ranges) {
      assert.ok(range.every(Number.isFinite));
    }
  });
});
