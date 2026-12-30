import {
  ROWS_AT_ONCE,
  VECTOR_FLOATS,
  multiplyKernel,
} from "./matrix-kernel.js";
import { atF32 } from "./at.js";

/**
 * @typedef {object} Matrix - Weights in WebAssembly memory, padded to whole vectors
 * @property {number} rows
 * @property {number} cols
 * @property {number} paddedRows
 * @property {number} paddedCols
 * @property {number} start - Position of the first weight, in floats
 * @typedef {{ weights: Matrix, bias: Float32Array }} Layer
 */

const FLOAT_BYTES = Float32Array.BYTES_PER_ELEMENT;
const PAGE_FLOATS = 65536 / FLOAT_BYTES;

const memory = new WebAssembly.Memory({ initial: 1 });
const multiplyRows = multiplyKernel(memory);
let floats = new Float32Array(memory.buffer);
let used = 0;

/** @param {number} count */
function reserve(count) {
  const start = used;
  used += count;
  const missing = used - floats.length;
  if (missing > 0) {
    memory.grow(Math.ceil(missing / PAGE_FLOATS));
    floats = new Float32Array(memory.buffer);
  }
  return start;
}

/** @param {number} count @param {number} multiple */
function roundUp(count, multiple) {
  return Math.ceil(count / multiple) * multiple;
}

/**
 * Copies row-major weights to where they multiply fast. They stay there as
 * long as the process, like the networks they belong to.
 * @param {Float32Array} weights
 * @param {number} rows
 * @param {number} cols
 * @returns {Matrix}
 */
export function createMatrix(weights, rows, cols) {
  const paddedRows = roundUp(rows, ROWS_AT_ONCE);
  const paddedCols = roundUp(cols, VECTOR_FLOATS);
  // The input and the output of a product follow the weights.
  const start = reserve(paddedRows * paddedCols + paddedCols + paddedRows);
  const matrix = { rows, cols, paddedRows, paddedCols, start };
  replaceFirstRows(matrix, weights);
  return matrix;
}

/**
 * @param {Matrix} matrix
 * @param {Float32Array} weights
 */
export function replaceFirstRows({ cols, paddedCols, start }, weights) {
  for (let row = 0; row * cols < weights.length; row += 1) {
    const values = weights.subarray(row * cols, (row + 1) * cols);
    floats.set(values, start + row * paddedCols);
  }
}

/**
 * @param {Matrix} matrix
 * @param {Float32Array} vector - Holds a value for each column, then anything
 * @returns {Float32Array} The product, valid until the next matrix is created
 *   or this one multiplies again
 */
export function multiply(matrix, vector) {
  const { rows, cols, paddedRows, paddedCols, start } = matrix;
  const input = start + paddedRows * paddedCols;
  const output = input + paddedCols;
  floats.set(vector.subarray(0, cols), input);
  multiplyRows(
    output * FLOAT_BYTES,
    start * FLOAT_BYTES,
    input * FLOAT_BYTES,
    paddedRows,
    paddedCols * FLOAT_BYTES,
  );
  return floats.subarray(output, output + rows);
}

/**
 * @param {Float32Array} out
 * @param {Layer} layer
 * @param {Float32Array} input
 * @param {{ relu?: boolean, skip?: Float32Array }} [options]
 */
export function applyLayer(out, { weights, bias }, input, options = {}) {
  const { relu = false, skip } = options;
  const product = multiply(weights, input);
  for (let i = 0; i < product.length; i += 1) {
    const sum =
      atF32(product, i) + atF32(bias, i) + (skip ? atF32(skip, i) : 0);
    out[i] = relu && sum < 0 ? 0 : sum;
  }
}
