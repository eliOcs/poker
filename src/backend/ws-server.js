import { WebSocketServer } from "ws";
import * as Player from "./poker/player.js";
import * as logger from "./logger.js";
import { getConnectionLogContext } from "./ws-json.js";
import { findOrLoadUser, parseCookies } from "./http-route-utils.js";
import { matchLiveRoute } from "../shared/routes.js";
import { WS_CLOSE_GAME_NOT_FOUND } from "../shared/ws-close-codes.js";
import {
  markPlayerConnected,
  markTournamentPlayerConnected,
  handlePlayerDisconnected,
  sendInitialTournamentMessage,
  sendInitialGameView,
} from "./ws-connection.js";
import { createMessageHandler } from "./ws-message-handler.js";
import { MAX_VOICE_CLIP_BYTES } from "../shared/voice-clip.js";
import { startWebSocketHeartbeat } from "./ws-heartbeat.js";

/**
 * @typedef {import('./user.js').User} UserType
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/game.js').BroadcastMessage} BroadcastMessage
 * @typedef {import('./logger.js').Log} Log
 * @typedef {import('./ws-json.js').TournamentStateMessage} TournamentStateMessage
 * @typedef {(player: import('./poker/seat.js').Player, game: Game, action: string, args: Record<string, unknown>) => boolean} ManagedTableActionHandler
 */

/**
 * @typedef {object} WebSocketServerParams
 * @property {import('http').Server} server
 * @property {Record<string, UserType>} users
 * @property {(id: string) => UserType|void} [loadUser]
 * @property {Map<string, Game>} games
 * @property {Map<import('ws').WebSocket, { user: UserType, gameId?: string, tournamentId?: string }>} clientConnections
 * @property {import('./rate-limit.js').RateLimiter} actionRateLimiter
 * @property {(req: import('http').IncomingMessage) => string} getRequestRateLimitKey
 * @property {(user: UserType, gameId: string) => Promise<Game|void>} resolveGameForUpgrade
 * @property {(message: BroadcastMessage) => { recipients: number, maxPayloadBytes: number }} broadcastGameMessage
 * @property {(gameId: string) => void} broadcastGameStateMessage
 * @property {(tournamentId: string, user: UserType) => TournamentStateMessage|undefined} buildTournamentStateMessage
 * @property {ManagedTableActionHandler} [handleManagedTableAction]
 */

/**
 * @param {import('./rate-limit.js').RateLimiter} actionRateLimiter
 * @param {(req: import('http').IncomingMessage) => string} getRequestRateLimitKey
 * @param {import('http').IncomingMessage} request
 * @param {import('stream').Duplex} socket
 * @returns {boolean}
 */
function allowUpgradeRequest(
  actionRateLimiter,
  getRequestRateLimitKey,
  request,
  socket,
) {
  const rateLimitKey = getRequestRateLimitKey(request);
  try {
    actionRateLimiter.check(rateLimitKey, { source: "ws-upgrade" });
  } catch (err) {
    socket.end(
      `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${/** @type {import('./rate-limit.js').RateLimitError} */ (err).retryAfterSeconds}\r\nConnection: close\r\n\r\n`,
    );
    return false;
  }
  return true;
}

/**
 * @param {Record<string, UserType>} users
 * @param {import('http').IncomingMessage} request
 * @param {(id: string) => UserType|void} [loadUser]
 * @returns {{
 *   user: UserType|undefined,
 *   gameId: string|undefined,
 *   tournamentId: string|undefined,
 *   liveKind: "cash"|"sitngo"|"bots"|"mtt"|"mtt_table"|undefined,
 * }}
 */
function getUpgradeSession(users, request, loadUser) {
  const cookies = parseCookies(request.headers.cookie ?? "");
  // An upgrade request always carries the URL it asks for.
  const liveRoute = matchLiveRoute(/** @type {string} */ (request.url));
  return {
    user: findOrLoadUser(users, cookies.phg ?? "", loadUser),
    liveKind: liveRoute?.kind,
    gameId: liveRoute?.tableId,
    tournamentId:
      liveRoute && "tournamentId" in liveRoute
        ? liveRoute.tournamentId
        : undefined,
  };
}

/**
 * @param {object} params
 * @param {"cash"|"sitngo"|"bots"|"mtt"|"mtt_table"} params.liveKind
 * @param {string|undefined} params.gameId
 * @param {Game|undefined} params.game
 * @param {TournamentStateMessage|undefined} params.initialTournamentMessage
 * @returns {boolean}
 */
function isUpgradeResourceAvailable({
  liveKind,
  gameId,
  game,
  initialTournamentMessage,
}) {
  if (gameId && !game) return false;
  if (liveKind === "mtt" && !initialTournamentMessage) return false;
  return true;
}

/**
 * @param {import('http').IncomingMessage} request
 * @param {import('stream').Duplex} socket
 * @param {Buffer} head
 * @param {WebSocketServerParams & { wss: WebSocketServer }} params
 */
async function handleUpgrade(request, socket, head, params) {
  const {
    users,
    loadUser,
    actionRateLimiter,
    getRequestRateLimitKey,
    resolveGameForUpgrade,
    buildTournamentStateMessage,
    wss,
  } = params;

  if (
    !allowUpgradeRequest(
      actionRateLimiter,
      getRequestRateLimitKey,
      request,
      socket,
    )
  ) {
    return;
  }

  const { user, gameId, tournamentId, liveKind } = getUpgradeSession(
    users,
    request,
    loadUser,
  );
  if (!user || !liveKind) {
    logger.warn("ws upgrade rejected", {
      request: { url: request.url },
      session: { hasPlayer: !!user },
      game: { tableId: gameId, found: false },
      tournament: { id: tournamentId, found: false },
    });
    socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return;
  }

  const resolvedGame = gameId
    ? await resolveGameForUpgrade(user, gameId)
    : undefined;
  const game = /** @type {import("./poker/game.js").Game|undefined} */ (
    resolvedGame
  );
  const initialTournamentMessage = tournamentId
    ? buildTournamentStateMessage(tournamentId, user)
    : undefined;

  if (
    !isUpgradeResourceAvailable({
      liveKind,
      gameId,
      game,
      initialTournamentMessage,
    })
  ) {
    logger.warn("ws upgrade rejected", {
      request: { url: request.url },
      session: { hasPlayer: true },
      game: { tableId: gameId, found: !!game },
      tournament: {
        id: tournamentId,
        found: !!initialTournamentMessage,
      },
    });
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.close(WS_CLOSE_GAME_NOT_FOUND);
    });
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit(
      "connection",
      ws,
      request,
      user,
      game,
      gameId,
      tournamentId,
      initialTournamentMessage,
    );
  });
}

/**
 * @param {{
 *   clientConnections: WebSocketServerParams["clientConnections"],
 *   games: WebSocketServerParams["games"],
 *   actionRateLimiter: WebSocketServerParams["actionRateLimiter"],
 *   broadcastGameMessage: WebSocketServerParams["broadcastGameMessage"],
 *   broadcastGameStateMessage: WebSocketServerParams["broadcastGameStateMessage"],
 *   handleManagedTableAction?: WebSocketServerParams["handleManagedTableAction"],
 * }} params
 */
function createConnectionHandler({
  clientConnections,
  games,
  actionRateLimiter,
  broadcastGameMessage,
  broadcastGameStateMessage,
  handleManagedTableAction,
}) {
  /**
   * @param {import("ws").WebSocket} ws
   * @param {import("http").IncomingMessage} _request
   * @param {UserType} user
   * @param {Game|undefined} game
   * @param {string|undefined} gameId
   * @param {string|undefined} tournamentId
   * @param {TournamentStateMessage|undefined} initialTournamentMessage
   */
  function handleConnection(
    ws,
    _request,
    user,
    game,
    gameId,
    tournamentId,
    initialTournamentMessage,
  ) {
    const playerRateLimitKey = `player:${user.id}`;
    const conn = { user, gameId, tournamentId };
    clientConnections.set(ws, conn);
    logger.info("ws connected", getConnectionLogContext(conn));

    const player = Player.fromUser(user);
    if (game && gameId) {
      markPlayerConnected(game, player, gameId, broadcastGameStateMessage);
    } else if (tournamentId) {
      markTournamentPlayerConnected(
        games,
        tournamentId,
        player,
        broadcastGameStateMessage,
      );
    }

    // Without a listener, an error event, such as for a message too long,
    // would throw and end the process. ws closes the socket itself.
    ws.on("error", (err) => {
      logger.warn("ws error", {
        ...getConnectionLogContext(conn),
        error: { message: err.message },
      });
    });

    ws.on("close", () => {
      if (!clientConnections.delete(ws)) return;

      logger.info("ws disconnected", getConnectionLogContext(conn));

      handlePlayerDisconnected(
        conn,
        games,
        clientConnections,
        broadcastGameMessage,
        broadcastGameStateMessage,
      );
    });

    ws.on(
      "message",
      createMessageHandler({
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
        handleManagedTableAction,
      }),
    );

    sendInitialTournamentMessage(ws, conn, initialTournamentMessage);

    if (game) {
      sendInitialGameView(ws, conn, game, player, broadcastGameMessage);
    }
  }

  return handleConnection;
}

/**
 * A socket closed at upgrade, for a missing game or tournament, is never
 * registered but stays with the heartbeat until its close handshake ends.
 * @param {WebSocketServerParams["clientConnections"]} clientConnections
 * @returns {(ws: import("ws").WebSocket) => void}
 */
export function createHeartbeatTimeoutLogger(clientConnections) {
  return (ws) => {
    const conn = clientConnections.get(ws);
    logger.warn(
      "ws heartbeat timeout",
      conn ? getConnectionLogContext(conn) : {},
    );
  };
}

/**
 * @param {WebSocketServerParams} params
 * @returns {{ wss: WebSocketServer }}
 */
export function createWebSocketServer(params) {
  const {
    server,
    clientConnections,
    games,
    actionRateLimiter,
    broadcastGameMessage,
    broadcastGameStateMessage,
    handleManagedTableAction,
  } = params;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_VOICE_CLIP_BYTES,
  });

  startWebSocketHeartbeat(wss, {
    onTimeout: createHeartbeatTimeoutLogger(clientConnections),
  });

  server.on("upgrade", (request, socket, head) => {
    void handleUpgrade(request, socket, head, { ...params, wss }).catch(
      (err) => {
        logger.error("ws upgrade failed", {
          request: { url: request.url },
          error: { message: err.message },
        });
        socket.end("HTTP/1.1 500 Internal Server Error\r\n\r\n");
      },
    );
  });

  wss.on(
    "connection",
    createConnectionHandler({
      clientConnections,
      games,
      actionRateLimiter,
      broadcastGameMessage,
      broadcastGameStateMessage,
      handleManagedTableAction,
    }),
  );

  return { wss };
}
