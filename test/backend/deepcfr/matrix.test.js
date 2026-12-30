import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMatrix, multiply } from "../../../src/backend/deepcfr/matrix.js";

/** @param {number} length @param {number} seed */
function numbers(length, seed) {
  return Float32Array.from({ length }, (_, i) => Math.sin(seed + i * i));
}

/** @param {Float32Array} weights @param {Float32Array} vector */
function multiplyByHand(weights, vector) {
  return Array.from({ length: weights.length / vector.length }, (_, row) =>
    vector.reduce(
      (sum, value, col) =>
        sum + value * (weights[row * vector.length + col] ?? NaN),
      0,
    ),
  );
}

describe("bot engine matrices", () => {
  for (const [rows, cols] of /** @type {const} */ ([
    [8, 4],
    [1, 1],
    [13, 7],
    [338, 512],
  ])) {
    it(`multiplies ${rows} rows of ${cols} by a vector`, () => {
      const [weights, vector] = [numbers(rows * cols, 1), numbers(cols, 2)];

      const product = multiply(createMatrix(weights, rows, cols), vector);

      const expected = multiplyByHand(weights, vector);
      assert.equal(product.length, rows);
      for (const [row, value] of product.entries()) {
        const error = Math.abs(value - (expected[row] ?? NaN));
        assert.ok(error < 1e-4, `row ${row} is off by ${error}`);
      }
    });
  }

  it("keeps earlier matrices intact as more are created", () => {
    const first = createMatrix(Float32Array.of(1, 2, 3, 4), 2, 2);
    createMatrix(numbers(1 << 18, 3), 512, 512);

    assert.deepEqual([...multiply(first, Float32Array.of(10, 1))], [12, 34]);
  });

  it("leaves the next matrix intact when a vector is longer than a row", () => {
    const first = createMatrix(Float32Array.of(1, 2, 3, 4), 2, 2);
    const next = createMatrix(Float32Array.of(5, 6, 7, 8), 2, 2);

    const product = [...multiply(first, new Float32Array(64).fill(1))];

    assert.deepEqual(product, [3, 7]);
    assert.deepEqual([...multiply(next, Float32Array.of(1, 1))], [11, 15]);
  });
});
