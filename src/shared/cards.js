/**
 * @typedef {import("../backend/poker/deck.js").Rank} Rank
 * @typedef {import("../backend/poker/deck.js").Suit} Suit
 * @typedef {import("../backend/poker/deck.js").Card} Card
 */

/** @type {Record<Suit, string>} */
export const SUIT_SYMBOLS = {
  h: "♥",
  d: "♦",
  c: "♣",
  s: "♠",
};

/** @type {Record<Rank, string>} */
export const RANK_DISPLAY = {
  A: "A",
  K: "K",
  Q: "Q",
  J: "J",
  T: "10",
  9: "9",
  8: "8",
  7: "7",
  6: "6",
  5: "5",
  4: "4",
  3: "3",
  2: "2",
};

/**
 * @param {Card} card
 * @returns {[Rank, Suit]}
 */
export function splitCard(card) {
  return [/** @type {Rank} */ (card[0]), /** @type {Suit} */ (card[1])];
}

/**
 * A card as players write it, such as "10♥".
 * @param {Card} card
 */
export function formatCard(card) {
  const [rank, suit] = splitCard(card);
  return `${RANK_DISPLAY[rank]}${SUIT_SYMBOLS[suit]}`;
}
