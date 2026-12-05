/** @typedef {import('../types.js').Cents} Cents */

/**
 * @param {Cents} cents
 * @returns {number}
 */
export function toDollars(cents) {
  return cents / 100;
}

/**
 * @param {number} dollars
 * @returns {Cents}
 */
export function toCents(dollars) {
  return Math.round(dollars * 100);
}
