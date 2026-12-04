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
