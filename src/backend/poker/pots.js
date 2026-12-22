import * as Seat from "./seat.js";
import { nextSeatIndex, seatEntries } from "./seat-index.js";

/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./seat.js').Seat} SeatType
 */

/**
 * @typedef {object} Pot
 * @property {Cents} amount - Chips in this pot
 * @property {import('./seat-index.js').SeatIndex[]} eligibleSeats - Seats eligible to win this pot
 * @property {boolean} [isUncalled] - Only one player contributed to this pot
 */

/**
 * @typedef {object} Award
 * @property {import('./seat-index.js').SeatIndex} seat
 * @property {Cents} amount - Amount awarded
 */

/**
 * @typedef {object} Contribution
 * @property {import('./seat-index.js').SeatIndex} seatIndex
 * @property {Cents} amount - Chips the seat has put in this hand
 * @property {boolean} folded
 */

/**
 * Calculates main pot and side pots based on player contributions
 *
 * Side pots are created when players go all-in for different amounts.
 * Each pot has an amount and a list of eligible players.
 *
 * @param {SeatType[]} seats - Array of seat objects
 * @returns {Pot[]} - The main pot first, then each side pot
 */
export function calculatePots(seats) {
  return potsFromContributions(seatContributions(seats, false));
}

/**
 * The pots as the table shows them. Bets join them as they sweep in, and a
 * bet nobody called is left out: it goes back to whoever made it.
 * @param {SeatType[]} seats
 * @param {boolean} betsSweeping
 * @returns {Cents[]}
 */
export function tablePots(seats, betsSweeping) {
  return shownPots(seatContributions(seats, betsSweeping));
}

/**
 * The amounts of the pots a table shows, main pot first. A bet nobody called
 * is no pot.
 * @param {Contribution[]} contributions
 * @returns {Cents[]}
 */
export function shownPots(contributions) {
  return potsFromContributions(contributions)
    .filter((pot) => !pot.isUncalled)
    .map((pot) => pot.amount);
}

/**
 * @param {SeatType[]} seats
 * @param {boolean} withBets - Count the bets in front of the seats too
 * @returns {Contribution[]}
 */
function seatContributions(seats, withBets) {
  return [...seatEntries(seats)].flatMap(([seatIndex, seat]) =>
    seat.empty
      ? []
      : [
          {
            seatIndex,
            amount: seat.totalInvested + (withBets ? seat.bet : 0),
            folded: seat.betting === "folded",
          },
        ],
  );
}

/**
 * @param {Contribution[]} allContributions
 * @returns {Pot[]} - The main pot first, then each side pot
 */
function potsFromContributions(allContributions) {
  const contributions = allContributions
    .filter((c) => c.amount > 0)
    .sort((a, b) => a.amount - b.amount);

  // Get unique investment levels
  const levels = [...new Set(contributions.map((c) => c.amount))];

  /** @type {Pot[]} */
  const pots = [];
  let previousLevel = 0;

  for (const level of levels) {
    // Calculate pot at this level
    const potAmount = contributions.reduce((sum, c) => {
      const contribution =
        Math.min(c.amount, level) - Math.min(c.amount, previousLevel);
      return sum + contribution;
    }, 0);

    // Find eligible players (not folded, contributed at least this level)
    const eligible = contributions
      .filter((c) => !c.folded && c.amount >= level)
      .map((c) => c.seatIndex);

    if (eligible.length > 0) {
      addPot(pots, {
        amount: potAmount,
        eligibleSeats: eligible,
        ...(contributions.filter((c) => c.amount >= level).length === 1
          ? { isUncalled: true }
          : {}),
      });
    }

    previousLevel = level;
  }

  return pots;
}

/**
 * A level only a folded player stopped at changes no one's eligibility, so
 * its chips join the pot below instead of opening a side pot.
 * @param {Pot[]} pots
 * @param {Pot} pot
 */
function addPot(pots, pot) {
  const previous = pots.at(-1);
  if (previous && isSameContest(previous, pot)) {
    previous.amount += pot.amount;
  } else {
    pots.push(pot);
  }
}

/**
 * @param {Pot} a
 * @param {Pot} b
 */
function isSameContest(a, b) {
  return (
    !a.isUncalled &&
    !b.isUncalled &&
    a.eligibleSeats.length === b.eligibleSeats.length &&
    a.eligibleSeats.every((seat, i) => seat === b.eligibleSeats[i])
  );
}

/**
 * Awards a pot to its winners. What does not divide evenly goes out a cent at
 * a time, from the first winner to the button's left.
 * @param {Pot} pot - The pot to award
 * @param {import('./seat-index.js').SeatIndex[]} winnerSeats - Winners' seats (several for a split)
 * @param {SeatType[]} seats - Array of seat objects
 * @param {import('./seat-index.js').SeatIndex} button
 * @returns {Award[]} - From the first winner to the button's left
 */
export function awardPot(pot, winnerSeats, seats, button) {
  const firstSeat = nextSeatIndex(seats, button);
  /** @param {number} seat */
  const seatsFromFirst = (seat) =>
    (seat - firstSeat + seats.length) % seats.length;
  const winners = winnerSeats
    .filter((seat) => pot.eligibleSeats.includes(seat))
    .sort((a, b) => seatsFromFirst(a) - seatsFromFirst(b));

  const share = Math.floor(pot.amount / winners.length);
  const remainder = pot.amount % winners.length;

  return winners.map((seatIndex, i) => {
    const award = share + (i < remainder ? 1 : 0);
    const seat = Seat.occupiedAt(seats, seatIndex);
    seat.stack += award;
    return { seat: seatIndex, amount: award };
  });
}
