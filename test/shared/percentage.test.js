import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fractionToPercentage } from "../../src/shared/percentage.js";

describe("percentage", () => {
  it("scales a fraction to percentage points", () => {
    assert.equal(fractionToPercentage(0.375), 37.5);
  });
});
