import { getGameInactivityMs } from "./game-eviction.js";
import { stopGameTick } from "./poker/game.js";
import { clearRecorder } from "./poker/hand-history/index.js";
import { saveTournament } from "./saved-tournament.js";
import * as logger from "./logger.js";

/**
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {Map<import('ws').WebSocket, { tournamentId?: string }>} ClientConnections
 */

/**
 * A tournament in registration comes back from its save and a finished one
 * from its summary when asked for again, so only a running one must stay.
 * @param {ManagedTournament} tournament
 */
function canEvictTournament(tournament) {
  return tournament.status !== "running";
}

/**
 * A tournament's lobby and its tables both connect with its id.
 * @param {ClientConnections} clientConnections
 * @param {string} tournamentId
 */
function isWatched(clientConnections, tournamentId) {
  for (const conn of clientConnections.values()) {
    if (conn.tournamentId === tournamentId) return true;
  }
  return false;
}

/**
 * A rebuilt tournament has no tables in memory, only their records. One in
 * registration is saved as it leaves, so its save dates from when it was
 * last watched.
 * @param {Map<string, ManagedTournament>} tournaments
 * @param {Map<string, Game>} games
 * @param {ManagedTournament} tournament
 */
function evict(tournaments, games, tournament) {
  for (const { tableId } of tournament.tables) {
    const game = games.get(tableId);
    if (!game) continue;
    stopGameTick(game);
    games.delete(tableId);
    clearRecorder(tableId);
  }
  saveTournament(tournament, games);
  tournaments.delete(tournament.id);
  logger.info("tournament evicted", { tournament: { id: tournament.id } });
}

/**
 * Evicts the tournaments nobody has watched for the inactivity period.
 * @returns {(options: {
 *   tournaments: Map<string, ManagedTournament>,
 *   games: Map<string, Game>,
 *   clientConnections: ClientConnections,
 *   now: number,
 * }) => string[]} the ids of the evicted tournaments
 */
export function createInactiveTournamentEvictor() {
  const inactivityMs = getGameInactivityMs();
  /** @type {Map<string, number>} */
  const lastWatchedAt = new Map();

  return function evictInactiveTournaments({
    tournaments,
    games,
    clientConnections,
    now,
  }) {
    /** @type {string[]} */
    const evictedIds = [];
    for (const [tournamentId, tournament] of tournaments) {
      const watchedAt = lastWatchedAt.get(tournamentId);
      if (
        !canEvictTournament(tournament) ||
        isWatched(clientConnections, tournamentId) ||
        watchedAt === undefined
      ) {
        lastWatchedAt.set(tournamentId, now);
      } else if (now - watchedAt >= inactivityMs) {
        evict(tournaments, games, tournament);
        evictedIds.push(tournamentId);
      }
    }
    for (const tournamentId of lastWatchedAt.keys()) {
      if (!tournaments.has(tournamentId)) lastWatchedAt.delete(tournamentId);
    }
    return evictedIds;
  };
}
