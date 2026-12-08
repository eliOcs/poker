/**
 * @typedef {import('../backend/poker/deck.js').Card | typeof import('../backend/poker/deck.js').HIDDEN} HoleCard
 */

/**
 * Whether cards cleared off the table animate away; not when motion is reduced.
 */
export function animatesLeaving() {
  return !globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * The cards to keep on screen while they animate away, when an update takes
 * every card off; none when the cards stay, or when motion is reduced.
 * @param {HoleCard[]|undefined} before
 * @param {HoleCard[]|undefined} after
 * @returns {HoleCard[]|undefined}
 */
export function getLeavingCards(before, after) {
  if (!before?.length || after?.length || !animatesLeaving()) return;
  return before;
}
