/**
 * Canonical 169 starting-hand classes in 13×13 matrix order (AA down to 22).
 *
 * @typedef {import("../backend/poker/deck.js").Rank} Rank
 * @typedef {import("../backend/learn-types.js").HandClass} HandClass
 */

const RANKS = /** @type {Rank[]} */ ([..."AKQJT98765432"]);

/** @type {readonly HandClass[]} */
export const HAND_ORDER = RANKS.flatMap((rank, row) =>
  RANKS.map(
    /** @returns {HandClass} */ (other, column) => {
      if (row === column) return /** @type {HandClass} */ (`${rank}${other}`);
      return /** @type {HandClass} */ (
        row < column ? `${rank}${other}s` : `${other}${rank}o`
      );
    },
  ),
);

/**
 * Total deck combinations for a hand class (6 pairs, 4 suited, 12 offsuit).
 * @param {HandClass} hand
 * @returns {number}
 */
export function handClassCombinations(hand) {
  if (hand.length === 2) return 6;
  return hand.endsWith("s") ? 4 : 12;
}
