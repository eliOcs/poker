/**
 * Lesson amounts are authored in big blinds while tables count cents, so an
 * amount in big blinds carries its unit in its type and reaches cents only
 * through a named conversion.
 *
 * @typedef {number & { readonly unit: "big blinds" }} BigBlinds
 * @typedef {import('../backend/poker/types.js').Cents} Cents
 */

/**
 * @param {number} amount
 * @returns {BigBlinds}
 */
export function bigBlinds(amount) {
  return /** @type {BigBlinds} */ (amount);
}

/**
 * @param {BigBlinds} amount
 * @param {Cents} bigBlind
 * @returns {Cents}
 */
export function bigBlindsToCents(amount, bigBlind) {
  return Math.round(amount * bigBlind);
}

/**
 * @param {Cents} amount
 * @param {Cents} bigBlind
 * @returns {BigBlinds}
 */
export function centsToBigBlinds(amount, bigBlind) {
  return bigBlinds(amount / bigBlind);
}
