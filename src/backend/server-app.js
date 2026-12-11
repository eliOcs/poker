import http from "node:http";
import * as PokerGame from "./poker/game.js";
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
import { createBotDriver } from "./bot-table.js";
import { createUpgradeGameResolver } from "./upgrade-game-resolver.js";
import { createHandRecorder } from "./hand-recorder.js";
import { createGameMessageRouter } from "./game-message-router.js";
import { saveLeavingMemory } from "./poker/saved-game.js";

/**
 * @typedef {import('./user.js').User} User
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./id.js').Id} Id
 */

const RATE_LIMIT_BLOCK_DURATION_MS = 30 * 60 * 1000;

/**
 * @param {{ BOT_ENGINE_PATH?: string, BOT_BLUEPRINT_PATH?: string }} env
 */
function startBotEngine({ BOT_ENGINE_PATH, BOT_BLUEPRINT_PATH }) {
  return BOT_ENGINE_PATH && BOT_BLUEPRINT_PATH
    ? createBotEngine({
        command: BOT_ENGINE_PATH,
        args: ["serve", "--blueprint", BOT_BLUEPRINT_PATH],
      })
    : UNAVAILABLE_BOT_ENGINE;
}

/**
 * @param {Record<string, User>} users
 */
function startGuestCleanup(users) {
  const runGuestUserCleanup = () => {
    try {
      cleanupOrphanGuestUsers(users);
    } catch (err) {
      logger.error("guest cleanup failed", { error: err });
    }
  };
  runGuestUserCleanup();
  return setInterval(runGuestUserCleanup, GUEST_CLEANUP_INTERVAL_MS).unref();
}

/**
 * @param {{ BOT_ENGINE_PATH?: string, BOT_BLUEPRINT_PATH?: string }} env
 */
export function createServerApp(env) {
  const server = http.createServer();
  /** @type {Record<string, User>} */
  const users = {};
  /** @type {Map<Id, Game>} */
  const games = new Map();
  /** @type {Map<import('ws').WebSocket, { user: User, gameId?: Id, tournamentId?: Id }>} */
  const clientConnections = new Map();
  const {
    broadcastGameMessage: broadcastToClients,
    broadcastGameStateMessage,
    broadcastTournamentStateMessage,
    buildTournamentStateMessage,
  } = createGameBroadcaster(games, clientConnections, {
    getTournamentView: (tournamentId, playerId) =>
      mttManager.getTournamentView(tournamentId, playerId),
    findTournamentView: (tournamentId, playerId) =>
      mttManager.findTournamentView(tournamentId, playerId),
  });

  /** @type {import('./poker/game.js').BroadcastHandler} */
  function broadcastGameMessage(message) {
    return routeGameMessage(message);
  }
  const botEngine = startBotEngine(env);
  const driveBots = createBotDriver({
    engine: botEngine,
    games,
    broadcast: broadcastGameMessage,
  });
  const mttManager = createMttManager({
    games,
    broadcastTableState: broadcastGameStateMessage,
    broadcastTournamentState: broadcastTournamentStateMessage,
    ensureTableTick: (game) => {
      PokerGame.ensureGameTick(game, broadcastGameMessage);
    },
  });
  const routeGameMessage = createGameMessageRouter({
    broadcast: broadcastToClients,
    recordHand: createHandRecorder(broadcastToClients),
    finishTournamentHand: mttManager.handleHandFinalized,
    driveBots,
  });
  const routes = createRoutes(users, games, broadcastGameStateMessage, {
    clientConnections,
    mttManager,
    botEngine,
    broadcastGameMessage,
  });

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
    const playerId = parseCookies(req.headers.cookie ?? "").phg;
    if (playerId && users[playerId]) return `player:${playerId}`;
    return `ip:${getClientIp(req)}`;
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
    const log = createLog("http_request");
    // A server's request always has its method and URL.
    const request = {
      method: /** @type {string} */ (req.method),
      path: /** @type {string} */ (req.url),
    };
    log.context.request = request;
    handleServerRequest(req, res, log)
      .catch((err) => {
        handleRequestError(res, log, err);
      })
      .finally(() => {
        log.context.request = { ...request, status: res.statusCode };
        emitLog(log);
      });
  });

  const { wss } = createWebSocketServer({
    server,
    users,
    loadUser: Store.loadUser,
    games,
    clientConnections,
    actionRateLimiter,
    getRequestRateLimitKey,
    resolveGameForUpgrade: createUpgradeGameResolver(games),
    broadcastGameMessage,
    broadcastGameStateMessage,
    buildTournamentStateMessage,
    handleManagedTableAction: mttManager.handleTableAction,
  });

  Store.initialize();
  mttManager.restoreSavedTournaments();
  const guestCleanupTimer = startGuestCleanup(users);
  const evictInactiveGames = createInactiveGameEvictor();
  const evictionTimer = setInterval(() => {
    evictInactiveGames({ games, clientConnections, createLog, emitLog });
    mttManager.evictInactiveTournaments(clientConnections);
  }, getGameEvictionIntervalMs()).unref();

  return {
    server,
    /** @param {string} signal */
    shutdown(signal) {
      logger.info("shutdown initiated", { signal });
      server.close(() => {
        logger.info("http server closed");
      });
      clearInterval(evictionTimer);
      clearInterval(guestCleanupTimer);
      wss.close();
      for (const [ws] of clientConnections) {
        ws.close(1001, "Server shutting down");
      }
      clientConnections.clear();
      // A tournament saves its tables with it, so before they go.
      mttManager.close();
      for (const game of games.values()) {
        PokerGame.stopGameTick(game);
        saveLeavingMemory(game);
      }
      games.clear();
      botEngine.close();
      Store.close();
      logger.info("shutdown complete");
    },
  };
}
