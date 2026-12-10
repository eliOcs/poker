import * as Seat from "./seat.js";
import * as Betting from "./betting.js";

/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('./seat.js').OccupiedSeat} OccupiedSeat
 * @typedef {import('./seat-index.js').SeatIndex} SeatIndex
 */

/**
 * @typedef {object} PreActionCheckFold
 * @property {'checkFold'} type
 */

/**
 * @typedef {object} PreActionCallAmount
 * @property {'callAmount'} type
 * @property {Cents} amount
 */

/**
 * @typedef {PreActionCheckFold|PreActionCallAmount} PreAction
 */

/**
 * @param {Game} game
 * @param {OccupiedSeat} seat
 * @param {SeatIndex} seatIndex
 * @returns {boolean}
 */
export function canSetPreAction(game, seat, seatIndex) {
  return (
    seat.betting !== "folded" &&
    seat.betting !== "all-in" &&
    !Seat.isSittingOut(seat) &&
    !Betting.hasOpenTurn(game, seatIndex) &&
    Betting.isBettingPhase(game.hand.phase)
  );
}

/**
 * Clears pre-action from a seat
 * @param {OccupiedSeat} seat
 */
export function clearPreAction(seat) {
  delete seat.preAction;
}

/**
 * Resolves a pre-action to a concrete action if valid.
 * @param {PreAction} preAction
 * @param {Game} game
 * @param {SeatIndex} seatIndex
 * @returns {{ action: "check" | "fold" | "allIn" | "call", args: { seat: SeatIndex } } | undefined}
 */
export function resolvePreAction(preAction, game, seatIndex) {
  const seat = Seat.occupiedAt(game.seats, seatIndex);
  const toCall = Betting.getCallAmount(game, seat);

  if (preAction.type === "checkFold") {
    if (toCall === 0) {
      return { action: "check", args: { seat: seatIndex } };
    }
    return { action: "fold", args: { seat: seatIndex } };
  }

  if (preAction.amount !== toCall) {
    return;
  }

  if (seat.stack <= toCall) {
    return { action: "allIn", args: { seat: seatIndex } };
  }
  return { action: "call", args: { seat: seatIndex } };
}

/**
 * Clears all callAmount pre-actions (called when bet changes)
 * @param {Game} game
 */
export function invalidateCallPreActions(game) {
  for (const seat of game.seats) {
    if (!seat.empty && seat.preAction?.type === "callAmount") {
      delete seat.preAction;
    }
  }
}
