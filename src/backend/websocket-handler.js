import * as PokerActions from "./poker/actions.js";
import * as PokerBetting from "./poker/betting.js";
import * as HandHistory from "./poker/hand-history/index.js";
import {
  classifyAllInAction,
  recordBettingAction,
} from "./poker/hand-history/record.js";
import * as ActionClock from "./poker/action-clock.js";
import * as PokerGame from "./poker/game.js";
import { finalizeFinishedHand } from "./poker/game-hand-lifecycle.js";

/**
 * @typedef {import('./poker/seat.js').Player} PlayerType
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/seat.js').OccupiedSeat} OccupiedSeat
 * @typedef {import('./poker/game-hand-lifecycle.js').FinalizedHand} FinalizedHand
 * @typedef {import('./poker/game.js').BroadcastHandler} BroadcastHandler
 * @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex
 */

export const BETTING_ACTIONS = [
  "check",
  "call",
  "bet",
  "raise",
  "fold",
  "allIn",
];

export const SHOW_CARD_ACTIONS = ["showCard1", "showCard2", "showBothCards"];

/**
 * Actions a player may send. The rest of the actions module drives the game
 * from the server and must not be reachable from a message.
 */
const PLAYER_ACTIONS = new Set([
  ...BETTING_ACTIONS,
  ...SHOW_CARD_ACTIONS,
  "muck",
  "toggleShowCard",
  "sit",
  "buyIn",
  "start",
  "sitOut",
  "cancelSitOut",
  "sitIn",
  "leave",
  "callClock",
]);

/**
 * Builds the arguments for a player's action. The seat is always the
 * sender's own, never one named in the message, so nobody can act for
 * another player.
 * @param {PlayerType} player
 * @param {string} action
 * @param {Record<string, unknown>} args
 * @param {SeatIndex | undefined} seatIndex - the sender's seat, if seated
 */
function getPlayerActionArgs(player, action, args, seatIndex) {
  if (!PLAYER_ACTIONS.has(action)) {
    throw new Error(`unknown action: ${action}`);
  }
  // Client joins always take the first available seat.
  if (action === "sit") return { player };
  if (seatIndex === undefined) {
    throw new Error("not seated at this table");
  }
  return { ...args, player, seat: seatIndex };
}

export { classifyAllInAction, recordBettingAction };

/**
 * Handles sitOut/leave actions that may cancel countdown
 * @param {Game} game
 * @returns {FinalizedHand|void}
 */
function handleSitOutOrLeave(game) {
  if (
    game.countdown !== undefined &&
    PokerActions.countPlayersWithChips(game) < 2
  ) {
    delete game.countdown;
    PokerGame.stopGameTick(game);
    return finalizeFinishedHand(game);
  }
  return;
}

/**
 * Handles betting actions (processes game flow)
 * @param {Game} game
 * @returns {FinalizedHand|void}
 */
function handleBettingAction(game) {
  ActionClock.reset(game.actionClock);
  return PokerGame.processGameFlow(game);
}

/** @type {Record<string, (game: Game) => FinalizedHand | void>} */
export const POST_ACTION_HANDLERS = {
  sitOut: handleSitOutOrLeave,
  cancelSitOut: handleSitOutOrLeave,
  leave: handleSitOutOrLeave,
  ...Object.fromEntries(
    [...SHOW_CARD_ACTIONS, "muck"].map((action) => [
      action,
      finalizeFinishedHand,
    ]),
  ),
  callClock: (game) => {
    ActionClock.start(game.actionClock);
    return;
  },
};

/**
 * Handles post-action side effects for specific actions
 * @param {string} action
 * @param {Game} game
 * @returns {FinalizedHand|void}
 */
export function handlePostAction(action, game) {
  const handler = POST_ACTION_HANDLERS[action];
  if (handler) {
    return handler(game);
  } else if (BETTING_ACTIONS.includes(action)) {
    return handleBettingAction(game);
  }
  return;
}

/**
 * Gets the player's seat data before an action
 * @param {Game} game
 * @param {PlayerType} player
 * @returns {{ seatIndex: SeatIndex | undefined, seatBefore?: OccupiedSeat, betBefore: number, currentBetBefore: number }}
 */
export function getSeatStateBefore(game, player) {
  const seatIndex = PokerGame.findPlayerSeatIndex(game, player);
  const seatBefore =
    seatIndex !== undefined &&
    !(
      /** @type {import('./poker/seat.js').Seat} */ (game.seats[seatIndex])
        .empty
    )
      ? /** @type {OccupiedSeat} */ (game.seats[seatIndex])
      : undefined;
  return {
    seatIndex,
    seatBefore,
    betBefore: seatBefore?.bet ?? 0,
    currentBetBefore: game.hand.currentBet,
  };
}

/**
 * Processes a poker action and records to history
 * @param {Game} game
 * @param {PlayerType} player
 * @param {string} action
 * @param {Record<string, unknown>} args
 * @returns {FinalizedHand|void}
 */
export function processPokerAction(game, player, action, args) {
  const { seatIndex, seatBefore, betBefore, currentBetBefore } =
    getSeatStateBefore(game, player);

  const actionArgs = getPlayerActionArgs(player, action, args, seatIndex);
  if (
    BETTING_ACTIONS.includes(action) &&
    seatIndex === PokerBetting.actingSeatIndex(game) &&
    PokerBetting.isTurnPending(game)
  ) {
    throw new Error("your turn has not started yet");
  }
  const actionResult = PokerActions[action](game, actionArgs);

  if (
    BETTING_ACTIONS.includes(action) &&
    seatIndex !== undefined &&
    seatBefore
  ) {
    const seatAfter = /** @type {OccupiedSeat} */ (game.seats[seatIndex]);
    recordBettingAction(
      game,
      player.id,
      action,
      seatAfter,
      betBefore,
      currentBetBefore,
    );
  }

  recordCardDecision(game, player, action, seatBefore, actionResult);

  return handlePostAction(action, game);
}

/**
 * Records a show or muck that took effect right away. One held until the hand
 * ends is recorded then.
 * @param {Game} game
 * @param {PlayerType} player
 * @param {string} action
 * @param {OccupiedSeat|undefined} seat
 * @param {unknown} actionResult - the cards a show revealed
 */
function recordCardDecision(game, player, action, seat, actionResult) {
  if (!seat) return;
  if (
    SHOW_CARD_ACTIONS.includes(action) &&
    Array.isArray(actionResult) &&
    actionResult.length > 0
  ) {
    HandHistory.recordShowdown(game.id, player.id, actionResult, true);
  }
  if (action === "muck" && seat.mucked) {
    HandHistory.recordShowdown(game.id, player.id, seat.cards, false);
  }
}

/**
 * Applies a player's action, then broadcasts the result: the finished hand,
 * if this action ended one, and the new state.
 * @param {Game} game
 * @param {PlayerType} player
 * @param {string} action
 * @param {Record<string, unknown>} args
 * @param {BroadcastHandler} broadcastGameMessage
 * @returns {{ recipients: number, maxPayloadBytes: number }} stats of the state broadcast
 */
export function applyGameAction(
  game,
  player,
  action,
  args,
  broadcastGameMessage,
) {
  const handData = processPokerAction(game, player, action, args);
  if (handData) {
    broadcastGameMessage({
      type: "handEnded",
      gameId: game.id,
      handNumber: handData.handNumber,
      potResults: handData.potResults,
      historyHand: handData.historyHand,
    });
  }
  const broadcast = broadcastGameMessage({
    type: "gameState",
    gameId: game.id,
  });
  PokerGame.ensureGameTick(game, broadcastGameMessage);
  return broadcast;
}
