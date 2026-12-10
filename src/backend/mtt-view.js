import * as Tournament from "../shared/tournament.js";
import { calculatePrizePool } from "./mtt-rebuy-policy.js";
import { rankTournamentField } from "./poker/ranking.js";
import {
  countActivePlayers,
  isTableReadyForNextHand,
  getTimeToNextLevel,
} from "./mtt-table-state.js";
import { isEntryPeriodOpen } from "./mtt-entry-policy.js";
import { ticksToSeconds } from "../shared/duration.js";

/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/types.js').Cents} Cents
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 * @typedef {import('./mtt.js').TournamentEntrant} TournamentEntrant
 * @typedef {import('./mtt.js').ManagedTournamentView} ManagedTournamentView
 * @typedef {import('./mtt.js').ManagedTournamentViewEntrant} ManagedTournamentViewEntrant
 * @typedef {import('./mtt.js').ManagedTournamentViewTable} ManagedTournamentViewTable
 */

/**
 * @param {ManagedTournament} tournament
 * @returns {ManagedTournamentViewEntrant[]}
 */
function buildEntrants(tournament) {
  return [...tournament.entrants.values()]
    .sort((a, b) => a.registrationOrder - b.registrationOrder)
    .map((entrant) => ({
      playerId: entrant.playerId,
      name: entrant.name,
      ...(entrant.avatarRevision
        ? { avatarRevision: entrant.avatarRevision }
        : {}),
      stack: entrant.stack,
      ...entrant.state,
    }));
}

/**
 * @param {ManagedTournament} tournament
 * @returns {import('./mtt.js').ManagedTournamentStatusView}
 */
function buildStatusView(tournament) {
  const { status } = tournament;
  if (status === "registration") return { status, standings: [] };
  const standings = buildStandings(tournament);
  // A tournament past registration has started, and a finished one ended.
  const startedAt = /** @type {string} */ (tournament.startedAt);
  if (status === "running") return { status, standings, startedAt };
  const endedAt = /** @type {string} */ (tournament.endedAt);
  return { status, standings, startedAt, endedAt };
}

/**
 * The field in standing order, each entry with the net result its place
 * would pay.
 * @param {ManagedTournament} tournament
 * @returns {import('./mtt.js').ManagedTournamentStanding[]}
 */
function buildStandings(tournament) {
  const entrants = buildEntrants(tournament);

  const field = entrants.map((entrant) => ({
    entrant,
    stack: entrant.stack,
    entries:
      1 +
      /** @type {TournamentEntrant} */ (
        tournament.entrants.get(entrant.playerId)
      ).rebuysUsed,
    finishPosition: entrant.finishPosition,
  }));
  return rankTournamentField(field, tournament.buyIn).map(
    ({ entrant, netWinnings }) => ({ ...entrant, netWinnings }),
  );
}

/**
 * A started tournament's projected net result for one of its entrants.
 * @param {ManagedTournament} tournament
 * @param {string} playerId
 * @returns {Cents}
 */
export function getTournamentNetWinnings(tournament, playerId) {
  return /** @type {Cents} */ (
    buildStandings(tournament).find((entrant) => entrant.playerId === playerId)
      ?.netWinnings
  );
}

/**
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 * @returns {ManagedTournamentViewTable[]}
 */
function buildTables(tournament, games) {
  return tournament.tables.map((table) => {
    const game = games.get(table.tableId);
    return {
      tableId: table.tableId,
      tableName: table.tableName,
      playerCount: game ? countActivePlayers(game) : 0,
      handNumber: game?.handNumber ?? /** @type {number} */ (table.handNumber),
      waiting: game ? isTableReadyForNextHand(game) : true,
      closed: table.closedAt !== undefined,
    };
  });
}

/**
 * @param {ManagedTournament} tournament
 * @param {TournamentEntrant|void} entrant
 * @param {string} playerId
 * @returns {ManagedTournamentView["currentPlayer"]}
 */
function buildCurrentPlayerView(tournament, entrant, playerId) {
  return {
    isOwner: tournament.ownerId === playerId,
    ...(entrant?.state ?? { status: "not_registered" }),
  };
}

/**
 * @param {ManagedTournament} tournament
 * @param {TournamentEntrant|void} entrant
 * @param {string} playerId
 * @returns {ManagedTournamentView["actions"]}
 */
function buildTournamentActions(tournament, entrant, playerId) {
  return {
    canRegister:
      entrant === undefined &&
      (tournament.status === "registration" || isEntryPeriodOpen(tournament)),
    canUnregister:
      tournament.status === "registration" &&
      entrant?.state.status === "registered",
    canStart:
      tournament.status === "registration" &&
      tournament.ownerId === playerId &&
      tournament.entrants.size >= 2,
    canRename:
      tournament.status !== "finished" && tournament.ownerId === playerId,
  };
}

/**
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 * @param {string} playerId
 * @returns {ManagedTournamentView}
 */
export function buildTournamentView(tournament, games, playerId) {
  const entrant = tournament.entrants.get(playerId);
  const entrants = buildEntrants(tournament);
  const prizePool = calculatePrizePool(tournament);
  const tables = buildTables(tournament, games);
  return {
    id: tournament.id,
    name: tournament.name,
    ...buildStatusView(tournament),
    ownerId: tournament.ownerId,
    owner: {
      id: tournament.ownerId,
      name: tournament.ownerName,
    },
    buyIn: tournament.buyIn,
    prizePool,
    maxRebuys: tournament.maxRebuys,
    entryPeriodLevels: tournament.entryPeriodLevels,
    entryPeriodOpen: tournament.entryPeriodOpen,
    tableSize: tournament.tableSize,
    speed: tournament.speed,
    level: tournament.level,
    timeToNextLevel: ticksToSeconds(getTimeToNextLevel(tournament)),
    onBreak: tournament.breakPhase.kind === "on",
    pendingBreak: tournament.breakPhase.kind === "pending",
    ...Tournament.copyTournamentSchedule(tournament),
    createdAt: tournament.createdAt,
    entrants,
    tables,
    currentPlayer: buildCurrentPlayerView(tournament, entrant, playerId),
    actions: buildTournamentActions(tournament, entrant, playerId),
  };
}
