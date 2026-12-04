import http from "http";
import * as PokerGame from "./poker/game.js";
import { recoverGameFromHistory } from "./poker/recovery.js";
import {
  createInactiveGameEvictor,
  getGameEvictionIntervalMs,
} from "./game-eviction.js";
import * as logger from "./logger.js";
import { createLog, emitLog } from "./logger.js";
import * as Store from "./store.js";
import { parseCookies, createRoutes, handleRequest } from "./http-routes.js";
import { throwIfHttpRateLimited } from "./http-route-utils.js";
import { createRateLimiter, getClientIp } from "./rate-limit.js";
import { handleRequestError } from "./http-error.js";
import { createGameBroadcaster } from "./game-broadcast.js";
import { createWebSocketServer } from "./ws-server.js";
import { createMttManager } from "./mtt.js";
import {
  cleanupOrphanGuestUsers,
  GUEST_CLEANUP_INTERVAL_MS,
} from "./guest-user-cleanup.js";
import { createBotEngine, UNAVAILABLE_BOT_ENGINE } from "./bot-engine.js";
import { createBotDriver, isBotTableLearner } from "./bot-table.js";
import { createHandRecorder } from "./hand-recorder.js";

/**
 * @typedef {import('./user.js').User} UserType
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./id.js').Id} Id
 */

const server = http.createServer();

/** @type {Record<string, UserType>} */
const users = {};

/** @type {Map<Id, Game>} */
const games = new Map();

/** @type {Map<import('ws').WebSocket, { user: UserType, gameId?: Id, tournamentId?: Id }>} */
const clientConnections = new Map();

const {
  broadcastGameMessage: rawBroadcastGameMessage,
  broadcastGameStateMessage,
  broadcastTournamentStateMessage,
  buildTournamentStateMessage,
} = createGameBroadcaster(games, clientConnections, {
  getTournamentView: (tournamentId, playerId) => {
    try {
      return mttManager?.getTournamentView(tournamentId, playerId);
    } catch {
      return;
    }
  },
});

let mttManager;

const { BOT_ENGINE_PATH, BOT_BLUEPRINT_PATH } = process.env;
const botEngine =
  BOT_ENGINE_PATH && BOT_BLUEPRINT_PATH
    ? createBotEngine({
        command: BOT_ENGINE_PATH,
        args: ["serve", "--blueprint", BOT_BLUEPRINT_PATH],
      })
    : UNAVAILABLE_BOT_ENGINE;

/** @param {import('./poker/game.js').BroadcastMessage} message */
function broadcastGameMessage(message) {
  if (message.type === "handEnded") {
    const game = games.get(message.gameId);
    if (game) {
      if (game.kind === "mtt" && mttManager) {
        mttManager.handleHandFinalized(game);
      }
      void recordHand(game, message.handNumber, message.historyHand);
    }
    return { recipients: 0, maxPayloadBytes: 0 };
  }
  // Before the broadcast, so the view already shows what the bots start.
  if (message.type === "gameState") driveBots(message.gameId);
  return rawBroadcastGameMessage(message);
}
const recordHand = createHandRecorder(rawBroadcastGameMessage);
const driveBots = createBotDriver({
  engine: botEngine,
  games,
  broadcast: broadcastGameMessage,
});
mttManager = createMttManager({
  games,
  broadcastTableState: broadcastGameStateMessage,
  broadcastTournamentState: broadcastTournamentStateMessage,
  ensureTableTick: (game) => {
    PokerGame.ensureGameTick(game, broadcastGameMessage);
  },
});
const routes = createRoutes(users, games, broadcastGameStateMessage, {
  clientConnections,
  mttManager,
  botEngine,
  broadcastGameMessage,
});

const RATE_LIMIT_BLOCK_DURATION_MS = 30 * 60 * 1000;
// HTTP requests and WebSocket actions share a budget per session or IP.
const actionRateLimiter = createRateLimiter({
  maxActions: 1_000,
  blockDurationMs: RATE_LIMIT_BLOCK_DURATION_MS,
});

/**
 * @param {import('http').IncomingMessage} req
 * @returns {string}
 */
function getRequestRateLimitKey(req) {
  const cookies = parseCookies(req.headers.cookie ?? "");
  const playerId = cookies.phg;
  if (playerId && users[playerId]) {
    return `player:${playerId}`;
  }
  return `ip:${getClientIp(req)}`;
}

/**
 * A bot table is private to its learner.
 * @param {Game} game
 * @param {UserType} user
 * @returns {boolean}
 */
function isOpenTo(game, user) {
  return game.kind !== "bots" || isBotTableLearner(game, user.id);
}

/**
 * @param {UserType|undefined} user
 * @param {Id|undefined} gameId
 * @returns {Promise<Game|void>}
 */
async function resolveGameForUpgrade(user, gameId) {
  if (!user || !gameId) {
    return;
  }

  const existingGame = games.get(gameId);
  if (existingGame) {
    return isOpenTo(existingGame, user) ? existingGame : undefined;
  }

  const recoveredGame = await recoverGameFromHistory(gameId).catch((err) => {
    logger.error("game recovery failed", {
      game: { tableId: gameId },
      error: { message: err.message },
    });
    return;
  });
  if (!recoveredGame) {
    return;
  }
  if (recoveredGame.kind === "mtt" || !isOpenTo(recoveredGame, user)) {
    return;
  }

  games.set(gameId, recoveredGame);
  logger.info("game recovered from hand history", {
    game: {
      id: gameId,
      handNumber: recoveredGame.handNumber,
      tournament: !!recoveredGame.tournament,
    },
  });
  return recoveredGame;
}

/**
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {import('./logger.js').Log} log
 */
async function handleServerRequest(req, res, log) {
  const key = getRequestRateLimitKey(req);
  throwIfHttpRateLimited(
    () => actionRateLimiter.check(key, { source: "http" }),
    log,
    "rateLimit",
  );
  await handleRequest(req, res, routes, {
    users,
    games,
    broadcast: broadcastGameStateMessage,
    log,
  });
}

server.on("request", (req, res) => {
  const url = req.url ?? "";
  const method = req.method ?? "GET";
  const log = createLog("http_request");
  log.context.request = { method, path: url };

  handleServerRequest(req, res, log)
    .catch((err) => {
      handleRequestError(res, log, err);
    })
    .finally(() => {
      log.context.request = {
        ...(log.context.request ?? {}),
        status: res.statusCode,
      };
      emitLog(log);
    });
});

createWebSocketServer({
  server,
  users,
  loadUser: Store.loadUser,
  games,
  clientConnections,
  actionRateLimiter,
  getRequestRateLimitKey,
  resolveGameForUpgrade,
  broadcastGameMessage,
  broadcastGameStateMessage,
  buildTournamentStateMessage,
  handleManagedTableAction: mttManager.handleTableAction,
});

Store.initialize();

function runGuestUserCleanup() {
  try {
    cleanupOrphanGuestUsers(users);
  } catch (err) {
    logger.error("guest cleanup failed", {
      error: err,
    });
  }
}

runGuestUserCleanup();
const guestCleanupTimer = setInterval(
  runGuestUserCleanup,
  GUEST_CLEANUP_INTERVAL_MS,
);
guestCleanupTimer.unref();

const evictInactiveGames = createInactiveGameEvictor();
const evictionTimer = setInterval(() => {
  evictInactiveGames({
    games,
    clientConnections,
    createLog,
    emitLog,
  });
}, getGameEvictionIntervalMs());

if (typeof evictionTimer.unref === "function") {
  evictionTimer.unref();
}

/** @param {string} signal */
async function gracefulShutdown(signal) {
  logger.info("shutdown initiated", { signal });
  server.close(() => {
    logger.info("http server closed");
  });
  clearInterval(evictionTimer);
  clearInterval(guestCleanupTimer);

  for (const [ws] of clientConnections) {
    ws.close(1001, "Server shutting down");
  }
  clientConnections.clear();

  for (const [, game] of games) {
    PokerGame.stopGameTick(game);
  }
  games.clear();

  mttManager?.close();
  botEngine.close();
  Store.close();
  logger.info("shutdown complete");
  process.exit(0);
}

process.on("SIGTERM", () => {
  void gracefulShutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void gracefulShutdown("SIGINT");
});

const port = Number(process.env.PORT);
const host = process.env.HOST;
if (host) {
  server.listen(port, host);
} else {
  server.listen(port);
}
