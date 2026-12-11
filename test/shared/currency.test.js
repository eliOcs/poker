import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatCurrency,
  formatSignedCurrency,
} from "../../src/shared/currency.js";

describe("currency", () => {
  it("shows cents only when an amount has them", () => {
    assert.equal(formatCurrency(150), "$1.50");
    assert.equal(formatCurrency(500000), "$5,000");
  });

  it("signs a result unless it is even", () => {
    assert.equal(formatSignedCurrency(52000), "+$520");
    assert.equal(formatSignedCurrency(-150), "-$1.50");
    assert.equal(formatSignedCurrency(0), "$0");
  });
});
