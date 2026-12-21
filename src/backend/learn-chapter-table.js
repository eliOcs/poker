import { BOTS } from "./bot-roster.js";
import { CHARON } from "./learn-coach.js";
import { LEARNER } from "./learn-chapter.js";
import { bigBlindsToCents } from "../shared/big-blinds.js";

/**
 * The table the basics chapters play at: six seats, the learner at the
 * bottom, Charon opposite, and four roster bots, so a beginner meets a full
 * table.
 *
 * @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex
 * @typedef {import('./poker/deck.js').Card} Card
 * @typedef {import('./learn-chapter.js').HandScript} HandScript
 * @typedef {import('../shared/big-blinds.js').BigBlinds} BigBlinds
 */

export const LEARNER_SEAT = /** @type {SeatIndex} */ (0);
// Opposite the learner, at the top of the table, under the coach's bubble.
export const CHARON_SEAT = /** @type {SeatIndex} */ (3);

/** @param {number} index */
const bot = (index) =>
  /** @type {(typeof BOTS)[number]} */ (BOTS[index]).player;

const PLAYERS = [LEARNER, bot(0), bot(1), CHARON.player, bot(2), bot(3)];
const BLINDS = { ante: 0, small: 50, big: 100 };
const STACK = 10000;

/**
 * @param {Partial<Record<SeatIndex, BigBlinds>>} stacks
 * @param {SeatIndex} seat
 */
function stackAt(stacks, seat) {
  const stack = stacks[seat];
  return stack === undefined ? STACK : bigBlindsToCents(stack, BLINDS.big);
}

/**
 * A hand at the basics table, with the cards each seat is dealt, from the
 * learner's seat around.
 * @param {[Card, Card][]} cards
 * @param {SeatIndex} [button] - By default the seat that makes the learner
 *   the big blind
 * @param {Partial<Record<SeatIndex, BigBlinds>>} [stacks] - The seats that
 *   start with another stack than 100 BB
 * @returns {Pick<HandScript, "blinds" | "button" | "seats">}
 */
export function dealAtBasicsTable(
  cards,
  button = /** @type {SeatIndex} */ (4),
  stacks = {},
) {
  return {
    blinds: BLINDS,
    button,
    seats: PLAYERS.map((player, index) => ({
      player,
      stack: stackAt(stacks, /** @type {SeatIndex} */ (index)),
      cards: /** @type {[Card, Card]} */ (cards[index]),
    })),
  };
}

/**
 * A hand at the basics table with the bots' seats empty, for a lesson only
 * the learner and Charon play: Charon has the button, so heads-up he posts
 * the small blind and the learner stays the big blind.
 * @param {[Card, Card]} learnerCards
 * @param {[Card, Card]} charonCards
 * @returns {Pick<HandScript, "blinds" | "button" | "seats">}
 */
export function dealHeadsUp(learnerCards, charonCards) {
  const dealt = new Map([
    [LEARNER_SEAT, learnerCards],
    [CHARON_SEAT, charonCards],
  ]);
  return {
    blinds: BLINDS,
    button: CHARON_SEAT,
    seats: PLAYERS.map((player, index) => {
      const cards = dealt.get(/** @type {SeatIndex} */ (index));
      return cards ? { player, stack: STACK, cards } : undefined;
    }),
  };
}

/** @param {number} seat */
export const fold = (seat) => ({
  kind: /** @type {const} */ ("bot"),
  seat: /** @type {SeatIndex} */ (seat),
  action: /** @type {const} */ ("fold"),
});
