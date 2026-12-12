/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./seat.js').Seat} Seat
 * @typedef {import('./seat.js').OccupiedSeat} OccupiedSeat
 *
 * @typedef {object} PotOdds - The price of a call
 * @property {Cents} call - Chips the call puts in
 * @property {Cents} pot - Chips the call can win, everything in the pot that it matches
 */

/**
 * @param {OccupiedSeat} seat
 * @returns {Cents}
 */
function handInvestment(seat) {
  return seat.totalInvested + seat.bet;
}

/**
 * A player who calls all-in for less can win from each opponent only as
 * much as they put in themselves; the rest goes to side pots.
 * @param {Seat[]} seats
 * @param {OccupiedSeat} caller
 * @param {Cents} call
 * @returns {PotOdds}
 */
export function potOdds(seats, caller, call) {
  const covered = handInvestment(caller) + call;
  const pot = seats
    .filter(/** @returns {seat is OccupiedSeat} */ (seat) => !seat.empty)
    .reduce((sum, seat) => sum + Math.min(handInvestment(seat), covered), 0);
  return { call, pot };
}
