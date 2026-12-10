import {
  readRecordedHandsSync,
  readTournamentSummarySync,
} from "./poker/hand-history/io.js";
import { DEFAULT_ENTRY_PERIOD_LEVELS } from "./mtt-entry-policy.js";
import { DEFAULT_MAX_REBUYS } from "./mtt-rebuy-policy.js";
import * as Store from "./store.js";
import { getUserAvatarRevision } from "./avatar.js";
import { compareTableOpening } from "./mtt-table-names.js";
import * as Tournament from "../shared/tournament.js";
import { ticks } from "../shared/duration.js";
import { calculateMttSchedule } from "./mtt-schedule.js";

/**
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 * @typedef {import('./mtt.js').TournamentEntrant} TournamentEntrant
 * @typedef {import('./mtt.js').ManagedTable} ManagedTable
 * @typedef {import('./poker/hand-history/parse.js').ParsedRecordedHand} ParsedRecordedHand
 * @typedef {import('./poker/hand-history/parse-tournament-summary.js').ParsedTournamentSummary} ParsedTournamentSummary
 */

/**
 * @typedef {object} RecoveredTable
 * @property {string} tableId
 * @property {string} tableName
 * @property {number} tableSize
 * @property {number} handNumber
 * @property {string} lastPlayedAt
 * @property {import('./poker/types.js').Cents} lastBigBlind
 */

/**
 * A player's name and avatar as they are now, which is what a finished
 * tournament's lobby shows: it follows its players' changes.
 * @param {string} playerId
 * @returns {Pick<TournamentEntrant, "name" | "avatarRevision">}
 */
function recoverPlayer(playerId) {
  const user = Store.loadUser(playerId);
  const avatarRevision = user && getUserAvatarRevision(user);
  return {
    name: user?.name ?? playerId,
    ...(avatarRevision ? { avatarRevision } : {}),
  };
}

/**
 * A table is indexed once its first hand is in its file.
 * @param {string} tableId
 * @returns {RecoveredTable}
 */
function recoverTable(tableId) {
  const lastHand = /** @type {ParsedRecordedHand} */ (
    readRecordedHandsSync(tableId).at(-1)
  );
  const { table_name, start_date_utc } = lastHand;
  if (table_name === undefined || start_date_utc === undefined) {
    throw new Error(`hand ${lastHand.game_number} lacks its table or time`);
  }
  return {
    tableId,
    tableName: table_name,
    tableSize: lastHand.table_size,
    handNumber: lastHand.handNumber,
    lastPlayedAt: start_date_utc,
    lastBigBlind: lastHand.big_blind_amount,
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
 * @param {ParsedTournamentSummary} summary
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
 * @param {ParsedTournamentSummary} summary
 * @returns {Tournament.MttSpeed}
 */
function recoverSpeed(summary) {
  return Tournament.recoverMttSpeed(
    summary.speed.type,
    summary.speed.round_time,
  );
}

/**
 * Players cannot choose how many re-entries a tournament allows, so one that
 * allowed any allowed the default.
 * @param {ParsedTournamentSummary} summary
 * @returns {number}
 */
function recoverMaxRebuys(summary) {
  return summary.flags.includes("Re-Entry") ? DEFAULT_MAX_REBUYS : 0;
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
 * The level the tournament's last hand was played at: the last one whose big
 * blind it reached.
 * @param {RecoveredTable[]} tables - at least one
 * @param {import('../shared/tournament.js').BlindLevel[]} blindLevels
 * @returns {number}
 */
function recoverFinalLevel(tables, blindLevels) {
  const [lastTable] = /** @type {[RecoveredTable]} */ (
    tables.toSorted((a, b) => b.lastPlayedAt.localeCompare(a.lastPlayedAt))
  );
  // Every schedule opens with the same blinds, so the first level is reached.
  const finalLevel =
    /** @type {import('../shared/tournament.js').BlindLevel} */ (
      blindLevels.findLast(({ big }) => big <= lastTable.lastBigBlind)
    );
  return finalLevel.level;
}

/**
 * @param {ParsedTournamentSummary} summary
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
        ...recoverPlayer(finish.player_name),
        state: isWinner
          ? {
              status: "winner",
              finishPosition: 1,
              tableId: latestTable.tableId,
            }
          : { status: "eliminated", finishPosition: finish.finish_position },
        stack: isWinner ? summary.initial_stack * totalEntries : 0,
        handsPlayed: latestTable.handNumber,
        rebuysUsed: rebuysByPlayer.get(finish.player_name) ?? 0,
        registrationOrder: index,
      };
    });
}

/**
 * @param {RecoveredTable[]} tables
 * @param {ParsedTournamentSummary} summary
 * @returns {ManagedTable[]}
 */
function recoverManagedTables(tables, summary) {
  return tables.toSorted(compareTableOpening).map((table, index) => ({
    tableId: table.tableId,
    tableName: table.tableName,
    createdOrder: index,
    createdAt: summary.start_date_utc,
    closedAt: summary.end_date_utc,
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
  const maxRebuys = recoverMaxRebuys(summary);
  const speed = recoverSpeed(summary);
  const initialStack = summary.initial_stack;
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
    buyIn: summary.buyin_amount,
    tableSize: recoverTableSize(tables),
    initialStack,
    speed,
    maxRebuys,
    entryPeriodLevels: DEFAULT_ENTRY_PERIOD_LEVELS,
    entryPeriodOpen: false,
    level: recoverFinalLevel(tables, schedule.blindLevels),
    levelTicks: ticks(0),
    breakPhase: { kind: "none" },
    pendingRebalance: false,
    ...schedule,
    createdAt: summary.start_date_utc,
    startedAt: summary.start_date_utc,
    endedAt: summary.end_date_utc,
    entrants: new Map(entrants.map((entrant) => [entrant.playerId, entrant])),
    tables: recoverManagedTables(tables, summary),
    nextRegistrationOrder: entrants.length,
  };
}
