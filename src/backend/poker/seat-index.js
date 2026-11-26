/**
 * Zero-based position of a seat in `game.seats`.
 * @typedef {number & { readonly __seat: "index" }} SeatIndex
 */

/**
 * One-based seat number, as Open Hand History files and players count seats.
 * @typedef {number & { readonly __seat: "number" }} SeatNumber
 */

/** @typedef {2 | 3 | 4 | 5 | 6 | 7 | 8 | 9} TableSize */

/**
 * @param {number} index
 * @returns {SeatIndex}
 */
export function seatIndex(index) {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`invalid seat index ${index}`);
  }
  return /** @type {SeatIndex} */ (index);
}

export const FIRST_SEAT = seatIndex(0);

/**
 * The seat after `index`, wrapping round the table.
 * @param {readonly unknown[]} seats
 * @param {SeatIndex} index
 * @returns {SeatIndex}
 */
export function nextSeatIndex(seats, index) {
  if (index >= seats.length) {
    throw new Error(`seat ${index} is not at a table of ${seats.length}`);
  }
  return /** @type {SeatIndex} */ ((index + 1) % seats.length);
}

/**
 * The first seat from `start`, going round the table, that satisfies the
 * predicate.
 * @template T
 * @param {readonly T[]} seats
 * @param {(seat: T) => boolean} predicate
 * @param {SeatIndex} [start]
 * @returns {SeatIndex | undefined}
 */
export function findSeatIndex(seats, predicate, start = FIRST_SEAT) {
  let current = start;
  do {
    const seat = seats[current];
    if (seat === undefined) {
      throw new Error(`seat ${current} is not at a table of ${seats.length}`);
    }
    if (predicate(seat)) return current;
    current = nextSeatIndex(seats, current);
  } while (current !== start);
  return undefined;
}
export const MIN_TABLE_SIZE = 2;
const MAX_TABLE_SIZE = 9;

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {TableSize}
 */
export function parseTableSize(value, label) {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < MIN_TABLE_SIZE ||
    value > MAX_TABLE_SIZE
  ) {
    throw new Error(`invalid ${label}`);
  }
  return /** @type {TableSize} */ (value);
}

/**
 * @param {SeatIndex} index
 * @returns {SeatNumber}
 */
export function toSeatNumber(index) {
  return /** @type {SeatNumber} */ (index + 1);
}

/**
 * @param {unknown} value
 * @param {TableSize} tableSize
 * @param {string} label
 * @returns {SeatIndex}
 */
export function parseSeatNumber(value, tableSize, label) {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > tableSize
  ) {
    throw new Error(`invalid ${label}`);
  }
  return seatIndex(value - 1);
}
