/**
 * Lesson frequencies count percentage points (0 to 100) while the bot engine
 * reports fractions (0 to 1), so a percentage carries its scale in its type
 * and a fraction becomes one only through a named conversion.
 *
 * @typedef {number & { readonly unit: "percent" }} Percentage
 */

/**
 * @param {number} points
 * @returns {Percentage}
 */
export function percentage(points) {
  return /** @type {Percentage} */ (points);
}

/**
 * @param {number} fraction
 * @returns {Percentage}
 */
export function fractionToPercentage(fraction) {
  return percentage(fraction * 100);
}
