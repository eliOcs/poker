/**
 * Multiplying a matrix by a vector is most of the work of a search, and
 * JavaScript has no vector instructions. This assembles the inner loop as a
 * WebAssembly module when the engine starts, so there is nothing to build.
 */

export const VECTOR_FLOATS = 4;
export const ROWS_AT_ONCE = 8;
const VECTOR_BYTES = 16;
const FLOAT_BYTES = 4;

const I32 = 0x7f;
const V128 = 0x7b;
const NO_RESULT = 0x40;
/** 2 ** 2 and 2 ** 4 byte alignment, as loads and stores encode it. */
const [FLOAT_ALIGN, VECTOR_ALIGN] = [2, 4];

/** @param {number} value @returns {number[]} */
function unsigned(value) {
  return value < 128 ? [value] : [(value & 127) | 128, ...unsigned(value >> 7)];
}

const op = {
  loop: [0x03, NO_RESULT],
  end: [0x0b],
  repeatIf: [0x0d, 0],
  /** @param {number} local */
  get: (local) => [0x20, local],
  /** @param {number} local */
  set: (local) => [0x21, local],
  /** @param {number} local */
  tee: (local) => [0x22, local],
  /** @param {number} value - Below 64, where signed and unsigned codes agree */
  i32: (value) => [0x41, value],
  isBelow: [0x49],
  add: [0x6a],
  subtract: [0x6b],
  addFloats: [0x92],
  /** @param {number} offset */
  storeFloat: (offset) => [0x38, FLOAT_ALIGN, ...unsigned(offset)],
  loadVector: [0xfd, 0x00, VECTOR_ALIGN, 0],
  zeroVector: [0xfd, 0x0c, ...new Array(VECTOR_BYTES).fill(0)],
  /** @param {number} lane */
  floatInLane: (lane) => [0xfd, 0x1f, lane],
  /** Multiplies two vectors and adds a third, rounding once where the CPU can. */
  multiplyAdd: [0xfd, ...unsigned(0x105)],
};

const [OUTPUT, WEIGHTS, INPUT, ROWS_LEFT, ROW_BYTES] = [0, 1, 2, 3, 4];
const [INPUT_AT, INPUT_END] = [5, 6];
const ROWS = Array.from({ length: ROWS_AT_ONCE }, (_, row) => ({
  offset: row * FLOAT_BYTES,
  weightsAt: 7 + row,
  sums: 8 + ROWS_AT_ONCE + row,
}));
const INPUT_VECTOR = 7 + ROWS_AT_ONCE;
const LOCALS = [2, 2 + ROWS_AT_ONCE, I32, 1 + ROWS_AT_ONCE, V128];

const startRows = [
  ...op.get(WEIGHTS),
  ...ROWS.flatMap(({ weightsAt, sums }) => [
    ...op.tee(weightsAt),
    ...op.get(ROW_BYTES),
    ...op.add,
    ...op.zeroVector,
    ...op.set(sums),
  ]),
  ...op.set(WEIGHTS),
];

const addNextColumns = [
  ...op.get(INPUT_AT),
  ...op.loadVector,
  ...op.set(INPUT_VECTOR),
  ...ROWS.flatMap(({ weightsAt, sums }) => [
    ...op.get(weightsAt),
    ...op.loadVector,
    ...op.get(INPUT_VECTOR),
    ...op.get(sums),
    ...op.multiplyAdd,
    ...op.set(sums),
    ...op.get(weightsAt),
    ...op.i32(VECTOR_BYTES),
    ...op.add,
    ...op.set(weightsAt),
  ]),
];

const storeSums = ROWS.flatMap(({ offset, sums }) => [
  ...op.get(OUTPUT),
  ...[0, 1, 2, 3].flatMap((lane) => [
    ...op.get(sums),
    ...op.floatInLane(lane),
    ...(lane === 0 ? [] : op.addFloats),
  ]),
  ...op.storeFloat(offset),
]);

const MULTIPLY = [
  ...op.loop,
  ...startRows,
  ...op.get(INPUT),
  ...op.tee(INPUT_AT),
  ...op.get(ROW_BYTES),
  ...op.add,
  ...op.set(INPUT_END),
  ...op.loop,
  ...addNextColumns,
  ...op.get(INPUT_AT),
  ...op.i32(VECTOR_BYTES),
  ...op.add,
  ...op.tee(INPUT_AT),
  ...op.get(INPUT_END),
  ...op.isBelow,
  ...op.repeatIf,
  ...op.end,
  ...storeSums,
  ...op.get(OUTPUT),
  ...op.i32(ROWS_AT_ONCE * FLOAT_BYTES),
  ...op.add,
  ...op.set(OUTPUT),
  ...op.get(ROWS_LEFT),
  ...op.i32(ROWS_AT_ONCE),
  ...op.subtract,
  ...op.tee(ROWS_LEFT),
  ...op.repeatIf,
  ...op.end,
  ...op.end,
];

/** @param {number} id @param {number[]} body */
function section(id, body) {
  return [id, ...unsigned(body.length), ...body];
}

/** @param {string} text */
function name(text) {
  return [text.length, ...Buffer.from(text)];
}

const FUNCTION_TYPE = [0x60, 5, I32, I32, I32, I32, I32, 0];
const IMPORTED_MEMORY = [...name("js"), ...name("memory"), 2, 0, 1];
const CODE = [...LOCALS, ...MULTIPLY];

const MODULE = new WebAssembly.Module(
  Uint8Array.from([
    ...Buffer.from("\0asm"),
    ...[1, 0, 0, 0],
    ...section(1, [1, ...FUNCTION_TYPE]),
    ...section(2, [1, ...IMPORTED_MEMORY]),
    ...section(3, [1, 0]),
    ...section(7, [1, ...name("multiply"), 0, 0]),
    ...section(10, [1, ...unsigned(CODE.length), ...CODE]),
  ]),
);

/**
 * Sizes are multiples of `ROWS_AT_ONCE` and `VECTOR_FLOATS`; positions are in
 * bytes.
 * @param {WebAssembly.Memory} memory
 * @returns {(output: number, weights: number, input: number, rows: number, rowBytes: number) => void}
 */
export function multiplyKernel(memory) {
  const { exports } = new WebAssembly.Instance(MODULE, { js: { memory } });
  return /** @type {any} */ (exports.multiply);
}
