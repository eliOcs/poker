import { clearRecorder } from "./poker/hand-history/index.js";
import {
  deleteAbandonedGameSaves,
  saveLeavingMemory,
} from "./poker/saved-game.js";
import { stopGameTick } from "./poker/game.js";

/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./user.js').User} UserType
 */

const DEFAULT_GAME_INACTIVITY_MS = 60 * 60 * 1000;
const DEFAULT_EVICTION_INTERVAL_MS = 60 * 60 * 1000;

/**
 * @param {string|undefined} value
 * @param {number} fallback
 * @returns {number}
 */
function parsePositiveMs(value, fallback) {
  if (!value) return fallback;
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * @returns {number}
 */
export function getGameInactivityMs() {
  return parsePositiveMs(
    process.env.GAME_INACTIVITY_MS,
    DEFAULT_GAME_INACTIVITY_MS,
  );
}

/**
 * @returns {number}
 */
export function getGameEvictionIntervalMs() {
  return parsePositiveMs(
    process.env.GAME_EVICTION_INTERVAL_MS,
    DEFAULT_EVICTION_INTERVAL_MS,
  );
}

/**
 * @param {Map<import('ws').WebSocket, { user: UserType, gameId?: string, tournamentId?: string }>} clientConnections
 * @param {string} gameId
 * @returns {boolean}
 */
export function hasConnectedClientsForGame(clientConnections, gameId) {
  for (const [, conn] of clientConnections) {
    if (conn.gameId === gameId) {
      return true;
    }
  }
  return false;
}

/**
 * Active MTT tables are children of an in-memory parent aggregate, so evicting
 * the table would orphan the running tournament state.
 * @param {Game} game
 * @returns {boolean}
 */
function canEvictGame(game) {
  return game.kind !== "mtt";
}

/**
 * @param {Map<string, Game>} games
 * @param {string} gameId
 * @param {Game} game
 */
function evict(games, gameId, game) {
  stopGameTick(game);
  saveLeavingMemory(game);
  games.delete(gameId);
  clearRecorder(gameId);
}

/**
 * @typedef {object} TrackedActivity
 * @property {number} handNumber
 * @property {number} seenAt
 */

/**
 * Creates a coarse inactivity evictor that treats game movement as hand-number changes.
 * No millisecond-level action tracking is required.
 *
 * @param {number} [defaultInactivityMs]
 * @returns {(options: {
 *   games: Map<string, Game>,
 *   clientConnections: Map<import('ws').WebSocket, { user: UserType, gameId?: string, tournamentId?: string }>,
 *   createLog: (message: string) => import('./logger.js').Log,
 *   emitLog: (log: import('./logger.js').Log) => void,
 *   now?: number,
 *   inactivityMs?: number
 * }) => number}
 */
export function createInactiveGameEvictor(
  defaultInactivityMs = getGameInactivityMs(),
) {
  /** @type {Map<string, TrackedActivity>} */
  const trackedByGameId = new Map();

  /**
   * @param {string} gameId
   * @param {Game} game
   * @param {number} now
   */
  function track(gameId, game, now) {
    trackedByGameId.set(gameId, { handNumber: game.handNumber, seenAt: now });
  }

  /**
   * @param {Map<string, Game>} games
   */
  function cleanupDeletedGames(games) {
    for (const trackedGameId of trackedByGameId.keys()) {
      if (!games.has(trackedGameId)) {
        trackedByGameId.delete(trackedGameId);
      }
    }
  }

  return function evictInactiveGames({
    games,
    clientConnections,
    createLog,
    emitLog,
    now = Date.now(),
    inactivityMs = defaultInactivityMs,
  }) {
    const log = createLog("eviction_sweep");
    let evictedCount = 0;
    /** @type {string[]} */
    const evictedGameIds = [];

    for (const [gameId, game] of games) {
      if (!canEvictGame(game)) {
        track(gameId, game, now);
        continue;
      }

      if (hasConnectedClientsForGame(clientConnections, gameId)) {
        track(gameId, game, now);
        continue;
      }

      const tracked = trackedByGameId.get(gameId);
      if (!tracked) {
        track(gameId, game, now);
        continue;
      }

      if (tracked.handNumber !== game.handNumber) {
        track(gameId, game, now);
        continue;
      }

      const idleMs = now - tracked.seenAt;
      if (idleMs < inactivityMs) {
        continue;
      }

      evict(games, gameId, game);
      trackedByGameId.delete(gameId);
      evictedCount += 1;
      evictedGameIds.push(gameId);
    }

    cleanupDeletedGames(games);
    deleteAbandonedGameSaves((gameId) => games.has(gameId), now);

    Object.assign(log.context, {
      games: {
        checked: games.size + evictedCount,
        evictedCount,
        evictedIds: evictedGameIds,
      },
    });
    emitLog(log);

    return evictedCount;
  };
}
