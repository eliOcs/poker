import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  COPIED_PLAY,
  copyAgreement,
} from "../../scripts/blueprint-copies/agreement.js";
import { loadRnadModelFromBuffer } from "../../src/backend/deepcfr/rnad-model.js";
import { mulberry32 } from "../../src/backend/poker/rng.js";

const fromRoot = (/** @type {string} */ file) =>
  fileURLToPath(new URL(`../../${file}`, import.meta.url));
const PREFLOP_COPY = fromRoot("src/backend/deepcfr/preflop-range-net.rnad");
const CHECK = fromRoot("scripts/check-blueprint-copies.js");

/** The bundled copy's model, trained on until it folds far more often. */
function foldingModel() {
  const file = fs.readFileSync(PREFLOP_COPY);
  const { dModel, policyHead } = loadRnadModelFromBuffer(file);
  const valueHeadFloats = dModel + 1;
  const foldBias =
    file.byteLength - 4 * (valueHeadFloats + policyHead.bias.length);
  file.writeFloatLE(file.readFloatLE(foldBias) + 5, foldBias);
  return loadRnadModelFromBuffer(file);
}

describe("blueprint copies check", () => {
  const copy = loadRnadModelFromBuffer(fs.readFileSync(PREFLOP_COPY));

  for (const [part, isCopied] of Object.entries(COPIED_PLAY)) {
    it(`tells a copy of ${part} play from another model's`, () => {
      /** @param {typeof copy} blueprint */
      const agreement = (blueprint) =>
        copyAgreement(blueprint, copy, isCopied, 50, mulberry32(1));

      assert.ok(agreement(copy) > 0.999);
      assert.ok(agreement(foldingModel()) < 0.97);
    });
  }

  it("refuses a blueprint that one copy does not match, so that its upload stops", () => {
    const args = [CHECK, PREFLOP_COPY];
    const checked = spawnSync(process.execPath, args, { encoding: "utf8" });

    assert.equal(checked.status, 1);
    assert.match(checked.stdout, /preflop copy agrees with this model on 100/);
    assert.match(checked.stderr, /^postflop-play-net.rnad was copied from/);
  });
});
