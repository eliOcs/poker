import * as Seat from "./poker/seat.js";
import * as z from "zod";
import * as Player from "./poker/player.js";
import * as PokerGame from "./poker/game.js";
import * as TableLog from "./poker/table-log.js";
import { canSetPreAction } from "./poker/pre-action.js";
import { createLog, emitLog, getSessionPlayerLogContext } from "./logger.js";
import { applyGameAction } from "./websocket-handler.js";
import { RateLimitError } from "./rate-limit.js";
import { sendWebSocketJson } from "./ws-json.js";
import { ClientMessage, MessageEnvelope } from "./client-message.js";

/** A burst of clips would back up slow listeners until they were dropped. */
const VOICE_CLIP_INTERVAL_MS = 2_000;
/** @type {WeakMap<UserType, number>} when each player may send a clip again */
const nextVoiceClipAt = new WeakMap();

/**
 * @typedef {import('./user.js').User} UserType
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/game.js').BroadcastMessage} BroadcastMessage
 * @typedef {import('./logger.js').Log} Log
 * @typedef {import('./ws-server.js').WebSocketServerParams} WebSocketServerParams
 * @typedef {import('./client-message.js').ClientMessageType} ClientMessageType
 */

/**
 * @param {Log} log
 * @param {Game} game
 * @param {UserType} user
 */
export function assignWsSessionContext(log, game, user) {
  /** @type {{ tableId: string, tournamentId?: string }} */
  const gameContext = { tableId: game.id };
  if (game.kind === "mtt") gameContext.tournamentId = game.tournamentId;
  Object.assign(log.context, {
    game: gameContext,
    ...getSessionPlayerLogContext(user),
  });
}

/**
 * @param {Game} game
 * @param {UserType} user
 * @param {Extract<ClientMessageType, { action: 'emote'|'chat' }>} message
 * @param {(message: BroadcastMessage) => void} broadcastGameMessage
 * @param {string} gameId
 */
function handleSocialAction(game, user, message, broadcastGameMessage, gameId) {
  if (!PokerGame.hasTableTalk(game)) {
    throw new Error("this table has no chat or emotes");
  }
  const player = Player.fromUser(user);
  const seatIndex = PokerGame.findPlayerSeatIndex(game, player);
  if (seatIndex === undefined) return;

  const speaker = { seat: seatIndex, name: player.name };
  TableLog.append(
    game.tableLog,
    message.action === "chat"
      ? { ...speaker, kind: "chat", message: message.message }
      : { ...speaker, kind: "emote", emoji: message.emoji },
  );
  broadcastGameMessage({ type: "social", gameId, seat: seatIndex, ...message });
}

/**
 * @param {Game} game
 * @param {UserType} user
 * @param {Extract<ClientMessageType, { action: 'preAction'|'clearPreAction' }>} message
 * @param {(gameId: string) => void} broadcastGameState
 * @param {string} gameId
 */
function handlePreAction(game, user, message, broadcastGameState, gameId) {
  const player = Player.fromUser(user);
  const seatIndex = PokerGame.findPlayerSeatIndex(game, player);
  if (seatIndex === undefined) return;

  const seat = Seat.occupiedAt(game.seats, seatIndex);

  if (message.action === "clearPreAction") {
    delete seat.preAction;
    broadcastGameState(gameId);
    return;
  }

  if (!canSetPreAction(game, seat, seatIndex)) {
    throw new Error("no pre-action to set now");
  }

  seat.preAction =
    message.type === "checkFold"
      ? { type: message.type }
      : { type: message.type, amount: message.amount };
  broadcastGameState(gameId);
}

/**
 * @param {Game} game
 * @param {import('./poker/seat.js').Player} player
 * @param {import('./websocket-handler.js').PlayerActionMessage} message
 * @param {(message: BroadcastMessage) => { recipients: number, maxPayloadBytes: number }} broadcastGameMessage
 * @returns {{ broadcast: { recipients: number, maxPayloadBytes: number }, gameSnapshot: ReturnType<typeof import('./poker/game-engine.js').gameStateSnapshot> }}
 */
function handleGameAction(game, player, message, broadcastGameMessage) {
  const broadcast = applyGameAction(
    game,
    player,
    message,
    broadcastGameMessage,
  );
  return { broadcast, gameSnapshot: PokerGame.gameStateSnapshot(game) };
}

/**
 * @param {import("ws").RawData} rawMessage
 * @returns {string}
 */
function getRawMessageText(rawMessage) {
  // ws delivers every message as one Buffer: binaryType stays "nodebuffer".
  return new TextDecoder().decode(/** @type {Buffer} */ (rawMessage));
}

/**
 * @template {z.ZodType} Schema
 * @param {Schema} schema
 * @param {unknown} data
 * @returns {z.output<Schema>}
 */
function parseMessage(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return result.data;
}

/**
 * @param {import("ws").WebSocket} ws
 * @param {import("./ws-json.js").ClientConn} conn
 * @param {string|undefined} actionId
 */
function sendActionAccepted(ws, conn, actionId) {
  if (!actionId) return;
  sendWebSocketJson(ws, conn, {
    type: "actionResult",
    actionId,
    accepted: true,
  });
}

/**
 * @param {import("ws").WebSocket} ws
 * @param {import("./ws-json.js").ClientConn} conn
 * @param {string|undefined} actionId
 * @param {string} message
 */
function sendActionError(ws, conn, actionId, message) {
  sendWebSocketJson(ws, conn, {
    ...(actionId && { type: "actionResult", actionId, accepted: false }),
    error: { message },
  });
}

/**
 * Plays a seated player's voice clip to the rest of the table, and notes in
 * the table log that they talked: the log keeps no audio.
 * @param {Buffer} clip
 * @param {{ game: Game|undefined, gameId: string|undefined, user: UserType, log: Log, broadcastGameMessage: WebSocketServerParams["broadcastGameMessage"] }} context
 */
function dispatchVoiceClip(
  clip,
  { game, gameId, user, log, broadcastGameMessage },
) {
  log.context.action = { name: "voice", bytes: clip.length };
  if (!game || !gameId) {
    throw new Error(
      "game actions are unavailable on tournament lobby connections",
    );
  }
  if (!PokerGame.hasTableTalk(game)) {
    throw new Error("this table has no voice chat");
  }
  const player = Player.fromUser(user);
  const seat = PokerGame.findPlayerSeatIndex(game, player);
  if (seat === undefined) return;
  if (Date.now() < (nextVoiceClipAt.get(user) ?? 0)) {
    throw new Error("wait a moment before talking again");
  }
  nextVoiceClipAt.set(user, Date.now() + VOICE_CLIP_INTERVAL_MS);

  TableLog.append(game.tableLog, { seat, name: player.name, kind: "voice" });
  log.context.broadcast = broadcastGameMessage({
    type: "voice",
    gameId,
    seat,
    speakerId: user.id,
    clip,
  });
}

/**
 * Dispatches a WebSocket action and updates the log context accordingly.
 * @param {{
 *   game: Game,
 *   player: import("./poker/seat.js").Player,
 *   user: UserType,
 *   message: Exclude<ClientMessageType, { action: 'ping' }>,
 *   gameId: string,
 *   log: Log,
 *   broadcastGameMessage: WebSocketServerParams["broadcastGameMessage"],
 *   broadcastGameStateMessage: WebSocketServerParams["broadcastGameStateMessage"],
 *   handleManagedTableAction: NonNullable<WebSocketServerParams["handleManagedTableAction"]>,
 * }} params
 */
function dispatchGameAction({
  game,
  player,
  user,
  message,
  gameId,
  log,
  broadcastGameMessage,
  broadcastGameStateMessage,
  handleManagedTableAction,
}) {
  if (message.action === "emote" || message.action === "chat") {
    handleSocialAction(game, user, message, broadcastGameMessage, gameId);
    log.context.game = {
      .../** @type {object} */ (log.context.game),
      handNumber: game.handNumber,
    };
    return;
  }

  if (message.action === "preAction" || message.action === "clearPreAction") {
    handlePreAction(game, user, message, broadcastGameStateMessage, gameId);
    log.context.game = {
      .../** @type {object} */ (log.context.game),
      handNumber: game.handNumber,
    };
    return;
  }

  const { action, ...args } = message;
  if (handleManagedTableAction(player, game, action, args)) {
    log.context.game = {
      .../** @type {object} */ (log.context.game),
      ...PokerGame.gameStateSnapshot(game),
    };
    return;
  }

  if (message.action === "rebuy") {
    throw new Error("no rebuy decision at this table");
  }
  const { broadcast, gameSnapshot } = handleGameAction(
    game,
    player,
    message,
    broadcastGameMessage,
  );
  Object.assign(log.context, {
    game: { .../** @type {object} */ (log.context.game), ...gameSnapshot },
    broadcast,
  });
}

/**
 * @param {{
 *   ws: import("ws").WebSocket,
 *   user: UserType,
 *   game: Game|undefined,
 *   gameId: string|undefined,
 *   conn: import("./ws-json.js").ClientConn,
 *   player: import("./poker/seat.js").Player,
 *   playerRateLimitKey: string,
 *   actionRateLimiter: WebSocketServerParams["actionRateLimiter"],
 *   broadcastGameMessage: WebSocketServerParams["broadcastGameMessage"],
 *   broadcastGameStateMessage: WebSocketServerParams["broadcastGameStateMessage"],
 *   handleManagedTableAction?: WebSocketServerParams["handleManagedTableAction"],
 * }} params
 * @returns {(rawMessage: import("ws").RawData, isBinary: boolean) => void}
 */
export function createMessageHandler({
  ws,
  user,
  game,
  gameId,
  conn,
  player,
  playerRateLimitKey,
  actionRateLimiter,
  broadcastGameMessage,
  broadcastGameStateMessage,
  handleManagedTableAction = () => false,
}) {
  return (rawMessage, isBinary) => {
    const log = createLog("ws_action");
    /** @type {string|undefined} */
    let actionId;
    if (game) {
      assignWsSessionContext(log, game, user);
    } else {
      Object.assign(log.context, getSessionPlayerLogContext(user));
    }

    try {
      log.context.rateLimit = actionRateLimiter.check(playerRateLimitKey, {
        source: "ws-action",
      });

      if (isBinary) {
        const clip = /** @type {Buffer} */ (rawMessage);
        dispatchVoiceClip(clip, {
          game,
          gameId,
          user,
          log,
          broadcastGameMessage,
        });
        return;
      }

      const data = JSON.parse(getRawMessageText(rawMessage));
      ({ actionId } = parseMessage(MessageEnvelope, data));
      const message = parseMessage(ClientMessage, data);
      const { action, ...args } = message;
      log.context.action = {
        name: action,
        ...(actionId && { actionId }),
        ...args,
      };

      if (message.action === "ping") {
        const { pingId } = message;
        sendWebSocketJson(ws, conn, {
          type: "pong",
          ...(pingId && { pingId }),
        });
        return;
      }

      if (!game || !gameId) {
        sendActionError(
          ws,
          conn,
          actionId,
          "game actions are unavailable on tournament lobby connections",
        );
        return;
      }

      dispatchGameAction({
        game,
        player,
        user,
        message,
        gameId,
        log,
        broadcastGameMessage,
        broadcastGameStateMessage,
        handleManagedTableAction,
      });
      sendActionAccepted(ws, conn, actionId);
    } catch (err) {
      if (err instanceof RateLimitError) {
        log.context.rateLimit = err.rateLimit;
      }
      log.context.error = { message: err.message };
      sendActionError(ws, conn, actionId, err.message);
    } finally {
      emitLog(log);
    }
  };
}
