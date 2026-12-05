import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selectValidationTargets } from "../../scripts/validate.js";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

describe("validate scope selection", () => {
  it("runs both suites on a clean tree", () => {
    assert.deepEqual(selectValidationTargets([], rootDir), {
      web: true,
      bot: true,
    });
  });

  it("runs only bot validation for bot-trainer changes", () => {
    assert.deepEqual(
      selectValidationTargets(["bot-trainer/src/deepcfr/cli.py"], rootDir),
      { web: false, bot: true },
    );
  });

  it("runs only web validation for unrelated frontend changes", () => {
    assert.deepEqual(
      selectValidationTargets(["src/frontend/app.js"], rootDir),
      { web: true, bot: false },
    );
  });

  it("runs both suites for Node bot engine assets, transitive dependencies, and preflop ranges", () => {
    assert.deepEqual(
      selectValidationTargets(
        ["src/backend/deepcfr/river-range-net.bin"],
        rootDir,
      ),
      { web: true, bot: true },
    );
    assert.deepEqual(
      selectValidationTargets(
        ["src/backend/poker/hand-history/contributions.js"],
        rootDir,
      ),
      { web: true, bot: true },
    );
    assert.deepEqual(
      selectValidationTargets(
        ["src/backend/poker/hand-history/to-cents.js"],
        rootDir,
      ),
      { web: true, bot: true },
    );
    assert.deepEqual(
      selectValidationTargets(["src/backend/learn-ranges.json"], rootDir),
      { web: true, bot: true },
    );
  });
});
