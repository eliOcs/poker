import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadRnadModelFromBuffer } from "../../src/backend/deepcfr/rnad-model.js";

const fromRoot = (/** @type {string} */ file) =>
  fileURLToPath(new URL(`../../${file}`, import.meta.url));
const COPY = fromRoot("src/backend/deepcfr/preflop-range-net.rnad");
const CHECK = fromRoot("scripts/check-preflop-copy.js");

/** @param {string} blueprint */
function check(blueprint) {
  const args = [CHECK, blueprint];
  return spawnSync(process.execPath, args, { encoding: "utf8" });
}

/** The bundled copy's model, trained on until it folds far more often. */
function foldingModel() {
  const file = fs.readFileSync(COPY);
  const { dModel, policyHead } = loadRnadModelFromBuffer(file);
  const valueHeadFloats = dModel + 1;
  const foldBias =
    file.byteLength - 4 * (valueHeadFloats + policyHead.bias.length);
  file.writeFloatLE(file.readFloatLE(foldBias) + 5, foldBias);
  return file;
}

describe("preflop copy check", () => {
  it("accepts a blueprint that plays like the bundled copy", () => {
    const { status, stdout } = check(COPY);

    assert.equal(status, 0);
    assert.match(stdout, /agrees with this model on 100\.0%/);
  });

  it("refuses a blueprint that plays differently, so that its upload stops", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preflop-copy-"));
    t.after(() => fs.rmSync(dir, { recursive: true }));
    const blueprint = path.join(dir, "retrained.rnad");
    fs.writeFileSync(blueprint, foldingModel());

    const { status, stderr } = check(blueprint);

    assert.equal(status, 1);
    assert.match(stderr, /copied from another model/);
  });
});
