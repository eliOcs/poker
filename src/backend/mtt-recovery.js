import {
  readHandsFromFileSync,
  readTournamentSummarySync,
} from "./poker/hand-history/io.js";
import { toCents } from "./poker/hand-history/to-cents.js";
import { DEFAULT_ENTRY_PERIOD_LEVELS } from "./mtt-entry-policy.js";
import * as Store from "./store.js";
import * as Tournament from "../shared/tournament.js";
import { calculateMttSchedule } from "./mtt-schedule.js";

/**
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 * @typedef {import('./mtt.js').TournamentEntrant} TournamentEntrant
 * @typedef {import('./mtt.js').ManagedTable} ManagedTable
 * @typedef {import('./poker/hand-history/index.js').OHHHand} OHHHand
 * @typedef {import('./poker/tournament-summary.js').OTSSummary} OTSSummary
 */

/**
 * @typedef {object} RecoveredTable
 * @property {string} tableId
 * @property {string} tableName
 * @property {number} tableSize
 * @property {number} handNumber
 * @property {string} lastPlayedAt
 */

/**
 * @param {string} playerId
 * @returns {string}
 */
function getPlayerName(playerId) {
  return Store.loadUser(playerId)?.name ?? playerId;
}

/**
 * @param {OHHHand} hand
 * @param {string} tableId
 * @returns {number}
 */
function readHandNumber(hand, tableId) {
  return Number.parseInt(hand.game_number.slice(`${tableId}-`.length), 10);
}

/**
 * A table is indexed once its first hand is in its file, and tournament
 * tables are always named.
 * @param {string} tableId
 * @returns {RecoveredTable}
 */
function recoverTable(tableId) {
  const lastHand = /** @type {OHHHand} */ (
    readHandsFromFileSync(tableId).at(-1)
  );
  return {
    tableId,
    tableName: /** @type {string} */ (lastHand.table_name),
    tableSize: lastHand.table_size,
    handNumber: readHandNumber(lastHand, tableId),
    lastPlayedAt: lastHand.start_date_utc,
  };
}

/**
 * @param {RecoveredTable[]} tables - at least one, as a finished tournament played hands
 * @returns {number}
 */
function recoverTableSize(tables) {
  return Math.max(...tables.map((table) => table.tableSize));
}

/**
 * @param {RecoveredTable[]} tables
 * @returns {Map<string, RecoveredTable>}
 */
function buildTableById(tables) {
  return new Map(tables.map((table) => [table.tableId, table]));
}

/**
 * @param {OTSSummary} summary
 * @returns {Map<string, number>}
 */
function buildRebuysByPlayer(summary) {
  return new Map(
    (summary.tournament_rebuys ?? []).map((rebuy) => [
      rebuy.player_name,
      rebuy.rebuys,
    ]),
  );
}

/**
 * @param {OTSSummary} summary
 * @returns {Tournament.MttSpeed}
 */
function recoverSpeed(summary) {
  // Every MTT summary records its speed.
  const speed = /** @type {NonNullable<OTSSummary["speed"]>} */ (summary.speed);
  return Tournament.recoverMttSpeed(speed.type, speed.round_time);
}

/**
 * @param {OTSSummary} summary
 * @param {Map<string, number>} rebuysByPlayer
 * @returns {number}
 */
function recoverMaxRebuys(summary, rebuysByPlayer) {
  if (!summary.flags.includes("Re-Entry")) return 0;
  return Math.max(1, ...rebuysByPlayer.values());
}

/**
 * Every player who finished played at one of the tournament's tables,
 * the one they played at last listed first.
 * @param {string} tournamentId
 * @param {string} playerId
 * @param {Map<string, RecoveredTable>} tableById
 * @returns {RecoveredTable}
 */
function findPlayerLatestTable(tournamentId, playerId, tableById) {
  const [latestLink] = Store.listPlayerTablesForTournament(
    playerId,
    tournamentId,
  );
  const { tableId } = /** @type {Store.PlayerTableLink} */ (latestLink);
  return /** @type {RecoveredTable} */ (tableById.get(tableId));
}

/**
 * @param {OTSSummary} summary
 * @param {RecoveredTable[]} tables
 * @param {string} tournamentId
 * @param {Map<string, number>} rebuysByPlayer
 * @returns {TournamentEntrant[]}
 */
function recoverEntrants(summary, tables, tournamentId, rebuysByPlayer) {
  const tableById = buildTableById(tables);
  const totalEntries =
    summary.player_count +
    [...rebuysByPlayer.values()].reduce((total, rebuys) => total + rebuys, 0);
  return summary.tournament_finishes_and_winnings
    .slice()
    .sort((a, b) => a.finish_position - b.finish_position)
    .map((finish, index) => {
      const isWinner = finish.finish_position === 1;
      const latestTable = findPlayerLatestTable(
        tournamentId,
        finish.player_name,
        tableById,
      );
      return {
        playerId: finish.player_name,
        name: getPlayerName(finish.player_name),
        status: isWinner ? "winner" : "eliminated",
        stack: isWinner ? toCents(summary.initial_stack) * totalEntries : 0,
        tableId: latestTable.tableId,
        finishPosition: finish.finish_position,
        handsPlayed: latestTable.handNumber,
        rebuysUsed: rebuysByPlayer.get(finish.player_name) ?? 0,
        registrationOrder: index,
      };
    });
}

/**
 * @param {RecoveredTable[]} tables
 * @param {string} endedAt
 * @returns {ManagedTable[]}
 */
function recoverManagedTables(tables, endedAt) {
  return tables
    .slice()
    .sort((a, b) => a.lastPlayedAt.localeCompare(b.lastPlayedAt))
    .map((table, index) => ({
      tableId: table.tableId,
      tableName: table.tableName,
      createdOrder: index,
      createdAt: table.lastPlayedAt,
      closedAt: endedAt,
      handNumber: table.handNumber,
    }));
}

/**
 * Rebuilds a finished MTT from its OTS summary and indexed table histories.
 * @param {string} tournamentId
 * @returns {ManagedTournament|undefined}
 */
export function recoverFinishedMttFromSummary(tournamentId) {
  const summary = readTournamentSummarySync(tournamentId);
  if (!summary || summary.type !== "MTT") return;

  const tables = Store.listTournamentTables(tournamentId).map((table) =>
    recoverTable(table.tableId),
  );
  const rebuysByPlayer = buildRebuysByPlayer(summary);
  const entrants = recoverEntrants(
    summary,
    tables,
    tournamentId,
    rebuysByPlayer,
  );
  const maxRebuys = recoverMaxRebuys(summary, rebuysByPlayer);
  const speed = recoverSpeed(summary);
  const initialStack = toCents(summary.initial_stack);
  const schedule = calculateMttSchedule({
    entrantCount: entrants.length,
    initialStack,
    rebuysEnabled: maxRebuys > 0,
    speed,
  });
  return {
    id: tournamentId,
    name: summary.tournament_name,
    status: "finished",
    ownerId: "unknown",
    buyIn: toCents(summary.buyin_amount),
    tableSize: recoverTableSize(tables),
    initialStack,
    speed,
    maxRebuys,
    entryPeriodLevels: DEFAULT_ENTRY_PERIOD_LEVELS,
    entryPeriodOpen: false,
    level: 1,
    levelTicks: 0,
    onBreak: false,
    pendingBreak: false,
    pendingRebalance: false,
    breakTicks: 0,
    ...schedule,
    createdAt: summary.start_date_utc,
    startedAt: summary.start_date_utc,
    endedAt: summary.end_date_utc,
    entrants: new Map(entrants.map((entrant) => [entrant.playerId, entrant])),
    tables: recoverManagedTables(tables, summary.end_date_utc),
    nextRegistrationOrder: entrants.length,
  };
}
