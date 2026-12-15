import * as HandHistory from "./index.js";
import * as Seat from "../seat.js";
import * as TableLog from "../table-log.js";

/**
 * @typedef {import('../game.js').Game} Game
 * @typedef {import('../seat-index.js').SeatIndex} SeatIndex
 * @typedef {"fold" | "check" | "call" | "bet" | "raise" | "allIn"} BettingAction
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
 * Records a betting action, once it has been taken, to hand history and the
 * table log
 * @param {Game} game
 * @param {SeatIndex} seatIndex
 * @param {BettingAction} action
 * @param {number} currentBetBefore - The current bet BEFORE the action was executed
 */
export function recordBettingAction(game, seatIndex, action, currentBetBefore) {
  const seat = Seat.occupiedAt(game.seats, seatIndex);
  const playerId = seat.player.id;
  const speaker = { seat: seatIndex, name: seat.player.name };

  if (action === "fold" || action === "check") {
    HandHistory.recordAction(game.id, playerId, action);
    TableLog.append(game.tableLog, { ...speaker, kind: "action", action });
    return;
  }

  const wager =
    action === "allIn"
      ? classifyAllInAction(0, currentBetBefore, seat.bet)
      : action;
  const allIn = action === "allIn" || seat.betting === "all-in";
  HandHistory.recordAction(game.id, playerId, wager, seat.bet, allIn);
  TableLog.append(game.tableLog, {
    ...speaker,
    kind: "action",
    action: wager,
    amount: seat.bet,
    allIn,
  });
}

/**
 * Records the cards a player shows, to hand history and the table log
 * @param {Game} game
 * @param {SeatIndex} seatIndex
 * @param {import('../deck.js').Card[]} cards
 */
export function recordShownCards(game, seatIndex, cards) {
  const { player } = Seat.occupiedAt(game.seats, seatIndex);
  HandHistory.recordShowdown(game.id, player.id, cards, true);
  TableLog.append(game.tableLog, {
    seat: seatIndex,
    name: player.name,
    kind: "show",
    cards: [...cards],
  });
}
