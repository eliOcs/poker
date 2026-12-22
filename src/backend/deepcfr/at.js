/**
 * Reads an index its caller keeps in bounds: the search walks arrays sized
 * for it, which TypeScript cannot see.
 * @template T
 * @param {ArrayLike<T>} array
 * @param {number} index
 * @returns {T}
 */
export function at(array, index) {
  return /** @type {T} */ (array[index]);
}

/**
 * Monomorphic typed-array reads keep V8's inline caches from turning
 * megamorphic across the solver's inner loops.
 * @param {Float32Array} array
 * @param {number} index
 * @returns {number}
 */
export function atF32(array, index) {
  return /** @type {number} */ (array[index]);
}

/**
 * @param {Int32Array} array
 * @param {number} index
 * @returns {number}
 */
export function atI32(array, index) {
  return /** @type {number} */ (array[index]);
}

/**
 * @param {Uint8Array} array
 * @param {number} index
 * @returns {number}
 */
export function atU8(array, index) {
  return /** @type {number} */ (array[index]);
}

/**
 * @param {readonly import("./cards.js").CardId[]} array
 * @param {number} index
 * @returns {import("./cards.js").CardId}
 */
export function atCard(array, index) {
  return /** @type {import("./cards.js").CardId} */ (array[index]);
}
