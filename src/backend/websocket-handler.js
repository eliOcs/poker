import * as Seat from "./poker/seat.js";
import * as PokerActions from "./poker/actions.js";
import * as PokerBetting from "./poker/betting.js";
import * as HandHistory from "./poker/hand-history/index.js";
import {
  classifyAllInAction,
  recordBettingAction,
  recordShownCards,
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
 * @typedef {import('./client-message.js').ClientMessageType} ClientMessageType
 * @typedef {Exclude<ClientMessageType, { action: "ping" | "emote" | "chat" | "preAction" | "clearPreAction" | "rebuy" }>} PlayerActionMessage
 * @typedef {Exclude<PlayerActionMessage["action"], "sit">} SeatedActionName
 */

/**
 * A seated player's message with the player and their own seat, one member
 * per message, so an action never comes apart from its fields.
 * @typedef {Exclude<PlayerActionMessage, { action: "sit" }> extends infer Message
 *   ? Message extends unknown
 *     ? Message & { player: PlayerType, seat: SeatIndex }
 *     : never
 *   : never} SeatedAction
 */

/**
 * The seated actions a handler takes. Bet and raise share one message.
 * @template {SeatedActionName} Action
 * @typedef {SeatedAction extends infer Message
 *   ? Message extends { action: infer Names }
 *     ? Action extends Names ? Message : never
 *     : never
 *   : never} SeatedActionFor
 */

/** @type {import('./poker/hand-history/record.js').BettingAction[]} */
export const BETTING_ACTIONS = [
  "check",
  "call",
  "bet",
  "raise",
  "fold",
  "allIn",
];

/**
 * @param {string} action
 * @returns {action is import('./poker/hand-history/record.js').BettingAction}
 */
const isBettingAction = (action) =>
  BETTING_ACTIONS.some((betting) => betting === action);

export const SHOW_CARD_ACTIONS = ["showCard1", "showCard2", "showBothCards"];

/**
 * The actions a seated player may send. The rest of the actions module drives
 * the game from the server and must not be reachable from a message.
 * @type {{ [Action in SeatedActionName]: (game: Game, args: SeatedActionFor<Action>) => unknown }}
 */
const SEATED_ACTIONS = {
  check: PokerActions.check,
  call: PokerActions.call,
  bet: PokerActions.bet,
  raise: PokerActions.raise,
  fold: PokerActions.fold,
  allIn: PokerActions.allIn,
  showCard1: PokerActions.showCard1,
  showCard2: PokerActions.showCard2,
  showBothCards: PokerActions.showBothCards,
  muck: PokerActions.muck,
  toggleShowCard: PokerActions.toggleShowCard,
  buyIn: PokerActions.buyIn,
  start: PokerActions.start,
  sitOut: PokerActions.sitOut,
  cancelSitOut: PokerActions.cancelSitOut,
  sitIn: PokerActions.sitIn,
  leave: PokerActions.leave,
  callClock: PokerActions.callClock,
};

/**
 * @param {Game} game
 * @param {SeatedAction} args
 */
function runSeatedAction(game, args) {
  // Each handler takes the members whose action selects it, so the action
  // keyed by args is the one its handler accepts.
  const handler = /** @type {(game: Game, args: SeatedAction) => unknown} */ (
    SEATED_ACTIONS[args.action]
  );
  return handler(game, args);
}

/**
 * Runs a player's action. The seat is always the sender's own, never one
 * named in the message, so nobody can act for another player.
 * @param {Game} game
 * @param {PlayerType} player
 * @param {PlayerActionMessage} message
 * @param {SeatIndex | undefined} seatIndex - the sender's seat, if seated
 */
function runPlayerAction(game, player, message, seatIndex) {
  // Client joins always take the first available seat.
  if (message.action === "sit") {
    PokerActions.sit(game, { player });
    return;
  }
  if (seatIndex === undefined) {
    throw new Error("not seated at this table");
  }
  return runSeatedAction(game, { ...message, player, seat: seatIndex });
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
  } else if (isBettingAction(action)) {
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
    seatIndex === undefined
      ? undefined
      : Seat.occupiedAt(game.seats, seatIndex);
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
 * @param {PlayerActionMessage} message
 * @returns {FinalizedHand|void}
 */
export function processPokerAction(game, player, message) {
  const { action } = message;
  const { seatIndex, seatBefore, currentBetBefore } = getSeatStateBefore(
    game,
    player,
  );

  if (
    isBettingAction(action) &&
    seatIndex === PokerBetting.actingSeatIndex(game) &&
    PokerBetting.isTurnPending(game)
  ) {
    throw new Error("your turn has not started yet");
  }
  const actionResult = runPlayerAction(game, player, message, seatIndex);

  if (isBettingAction(action) && seatIndex !== undefined && seatBefore) {
    recordBettingAction(game, seatIndex, action, currentBetBefore);
  }

  recordCardDecision(game, seatIndex, action, actionResult);

  return handlePostAction(action, game);
}

/**
 * Records a show or muck that took effect right away. One held until the hand
 * ends is recorded then.
 * @param {Game} game
 * @param {SeatIndex | undefined} seatIndex - the sender's seat, if seated
 * @param {string} action
 * @param {unknown} actionResult - the cards a show revealed
 */
function recordCardDecision(game, seatIndex, action, actionResult) {
  if (seatIndex === undefined) return;
  if (
    SHOW_CARD_ACTIONS.includes(action) &&
    Array.isArray(actionResult) &&
    actionResult.length > 0
  ) {
    recordShownCards(game, seatIndex, actionResult);
  }
  if (action !== "muck") return;
  const seat = Seat.occupiedAt(game.seats, seatIndex);
  if (seat.disclosure.kind === "mucked") {
    HandHistory.recordShowdown(game.id, seat.player.id, seat.cards, false);
  }
}

/**
 * Applies a player's action, then broadcasts the result: the finished hand,
 * if this action ended one, and the new state.
 * @param {Game} game
 * @param {PlayerType} player
 * @param {PlayerActionMessage} message
 * @param {BroadcastHandler} broadcastGameMessage
 * @returns {{ recipients: number, maxPayloadBytes: number }} stats of the state broadcast
 */
export function applyGameAction(game, player, message, broadcastGameMessage) {
  const handData = processPokerAction(game, player, message);
  if (handData) {
    broadcastGameMessage({
      type: "handEnded",
      game,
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
