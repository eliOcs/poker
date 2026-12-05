import * as Actions from "./actions.js";
import * as Betting from "./betting.js";
import * as ActionClock from "./action-clock.js";
import * as HandHistory from "./hand-history/index.js";
import * as PreAction from "./pre-action.js";
import { recordBettingAction } from "./hand-history/record.js";

/**
 * @typedef {import('./game.js').Game} Game
 */

/** @param {Generator} gen */
export function runAll(gen) {
  while (!gen.next().done);
}

/**
 * Acts for a player who is not there to: checks when that is free, folds
 * otherwise.
 * @param {Game} game
 * @param {import('./seat-index.js').SeatIndex} seatIndex
 */
export function actForAbsentPlayer(game, seatIndex) {
  const seat = /** @type {import('./seat.js').OccupiedSeat} */ (
    game.seats[seatIndex]
  );
  const action = seat.bet === game.hand.currentBet ? "check" : "fold";
  Actions[action](game, { seat: seatIndex });
  HandHistory.recordAction(game.id, seat.player.id, action);
}

/**
 * @param {Game} game
 * @returns {boolean} whether it acted for anyone
 */
export function actForSittingOutPlayers(game) {
  let actedForAny = false;
  for (
    let actingSeat = Betting.actingSeatIndex(game);
    actingSeat !== undefined &&
    /** @type {import('./seat.js').OccupiedSeat} */ (game.seats[actingSeat])
      .sittingOut;
    actingSeat = Betting.actingSeatIndex(game)
  ) {
    actForAbsentPlayer(game, actingSeat);
    actedForAny = true;
  }
  return actedForAny;
}

/**
 * @param {Game} game
 */
export function executePreActions(game) {
  for (
    let seatIndex = Betting.actingSeatIndex(game);
    seatIndex !== undefined && !Betting.isTurnPending(game);
    seatIndex = Betting.actingSeatIndex(game)
  ) {
    const seat = /** @type {import('./seat.js').Seat} */ (
      game.seats[seatIndex]
    );

    if (
      seat.empty ||
      !(/** @type {import('./seat.js').OccupiedSeat} */ (seat).preAction)
    ) {
      break;
    }

    const occupiedSeat = /** @type {import('./seat.js').OccupiedSeat} */ (seat);
    const preAction = /** @type {import('./pre-action.js').PreAction} */ (
      occupiedSeat.preAction
    );
    const betBefore = occupiedSeat.bet;
    const currentBetBefore = game.hand.currentBet;
    const resolved = PreAction.resolvePreAction(preAction, game, seatIndex);
    PreAction.clearPreAction(occupiedSeat);

    if (!resolved) break;

    Actions[resolved.action](game, resolved.args);

    const seatAfter = /** @type {import('./seat.js').OccupiedSeat} */ (
      game.seats[seatIndex]
    );
    recordBettingAction(
      game,
      seatAfter.player.id,
      resolved.action,
      seatAfter,
      betBefore,
      currentBetBefore,
    );

    ActionClock.reset(game.actionClock);
  }
}
