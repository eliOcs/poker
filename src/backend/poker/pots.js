import * as Seat from "./seat.js";
import { seatEntries } from "./seat-index.js";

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
 * Calculates main pot and side pots based on player contributions
 *
 * Side pots are created when players go all-in for different amounts.
 * Each pot has an amount and a list of eligible players.
 *
 * @param {SeatType[]} seats - Array of seat objects
 * @returns {Pot[]} - Array of pots, from smallest (first to be awarded) to main pot
 */
export function calculatePots(seats) {
  // Get all unique contribution levels from players in the hand
  const contributions = [...seatEntries(seats)]
    .flatMap(([seatIndex, seat]) =>
      !seat.empty && seat.totalInvested > 0
        ? [
            {
              seatIndex,
              amount: seat.totalInvested,
              folded: seat.betting === "folded",
            },
          ]
        : [],
    )
    .sort((a, b) => a.amount - b.amount);

  if (contributions.length === 0) {
    return [];
  }

  // Get unique investment levels
  const levels = [...new Set(contributions.map((c) => c.amount))].sort(
    (a, b) => a - b,
  );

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

    if (potAmount > 0 && eligible.length > 0) {
      pots.push({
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
 * Awards a pot to winner(s), handling splits for ties
 * @param {Pot} pot - The pot to award
 * @param {import('./seat-index.js').SeatIndex[]} winnerSeats - Winners' seats (several for a split)
 * @param {SeatType[]} seats - Array of seat objects
 * @returns {Award[]} - Array of { seat, amount } awards
 */
export function awardPot(pot, winnerSeats, seats) {
  const winners = winnerSeats.filter((seat) =>
    pot.eligibleSeats.includes(seat),
  );

  const share = Math.floor(pot.amount / winners.length);
  const remainder = pot.amount % winners.length;

  return winners.map((seatIndex, i) => {
    // First winner gets the odd chips
    const award = share + (i === 0 ? remainder : 0);
    const seat = Seat.occupiedAt(seats, seatIndex);
    seat.stack += award;
    return { seat: seatIndex, amount: award };
  });
}
