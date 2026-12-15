import * as HandHistory from "./index.js";
import * as Seat from "../seat.js";

/**
 * @typedef {import('../game.js').Game} Game
 * @typedef {import('../seat-index.js').SeatIndex} SeatIndex
 */

/**
 * Classifies an all-in action as call, bet, or raise based on game context
 * @param {number} _betBefore - Player's bet before the action (unused)
 * @param {number} currentBet - Current bet to match
 * @param {number} finalBet - Player's bet after going all-in
 * @returns {'call'|'bet'|'raise'}
 */
export function classifyAllInAction(_betBefore, currentBet, finalBet) {
  // No current bet means this is an opening bet
  if (currentBet === 0) {
    return "bet";
  }
  // Final bet <= current bet means calling (possibly for less)
  if (finalBet <= currentBet) {
    return "call";
  }
  // Going all-in for more than current bet is a raise
  return "raise";
}

/**
 * Records a betting action, once it has been taken, to hand history
 * @param {Game} game
 * @param {SeatIndex} seatIndex
 * @param {string} action
 * @param {number} currentBetBefore - The current bet BEFORE the action was executed
 */
export function recordBettingAction(game, seatIndex, action, currentBetBefore) {
  const seat = Seat.occupiedAt(game.seats, seatIndex);
  const playerId = seat.player.id;

  if (action === "fold" || action === "check") {
    HandHistory.recordAction(game.id, playerId, action);
    return;
  }

  if (action === "allIn") {
    const historyAction = classifyAllInAction(0, currentBetBefore, seat.bet);
    HandHistory.recordAction(game.id, playerId, historyAction, seat.bet, true);
    return;
  }

  // call, bet, raise
  HandHistory.recordAction(
    game.id,
    playerId,
    action,
    seat.bet,
    seat.betting === "all-in",
  );
}
