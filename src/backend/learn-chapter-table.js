import { BOTS } from "./bot-roster.js";
import { CHARON } from "./learn-coach.js";
import { LEARNER } from "./learn-chapter.js";

/**
 * The table the basics chapters play at: six seats, the learner at the
 * bottom as the big blind, Charon opposite, and four roster bots who fold
 * every hand, so a beginner meets a full table without a crowd in the pot.
 *
 * @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex
 * @typedef {import('./poker/deck.js').Card} Card
 * @typedef {import('./learn-chapter.js').HandScript} HandScript
 */

export const LEARNER_SEAT = /** @type {SeatIndex} */ (0);
// Opposite the learner, at the top of the table, under the coach's bubble.
export const CHARON_SEAT = /** @type {SeatIndex} */ (3);

/** @param {number} index */
const bot = (index) =>
  /** @type {(typeof BOTS)[number]} */ (BOTS[index]).player;

const PLAYERS = [LEARNER, bot(0), bot(1), CHARON.player, bot(2), bot(3)];

/**
 * A hand at the basics table, with the cards each seat is dealt, from the
 * learner's seat around.
 * @param {[Card, Card][]} cards
 * @returns {Pick<HandScript, "blinds" | "button" | "seats">}
 */
export function dealAtBasicsTable(cards) {
  return {
    blinds: { ante: 0, small: 50, big: 100 },
    button: /** @type {SeatIndex} */ (4),
    seats: PLAYERS.map((player, index) => ({
      player,
      stack: 10000,
      cards: /** @type {[Card, Card]} */ (cards[index]),
    })),
  };
}

/** @param {number} seat */
export const fold = (seat) => ({
  kind: /** @type {const} */ ("bot"),
  seat: /** @type {SeatIndex} */ (seat),
  action: /** @type {const} */ ("fold"),
});
