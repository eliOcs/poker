import * as PokerGame from "./poker/game.js";
import {
  applyTournamentStateToTable,
  clearTableWinner,
  resetClosedTable,
} from "./mtt-table-state.js";
import { getActiveSeatIndexes, movePlayer } from "./mtt-seating.js";
import { allocateManagedTableIdentity } from "./mtt-table-names.js";

/**
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 * @typedef {import('./mtt.js').ManagedTable} ManagedTable
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {{ table: ManagedTable, game: Game, activePlayers: number }} OpenTable
 */

/**
 * Opens a table for a tournament that has started.
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 * @param {{ finalTable: boolean }} options
 * @returns {{ table: ManagedTable, game: Game }}
 */
export function createManagedTable(tournament, games, options) {
  const { tableName, createdOrder } = allocateManagedTableIdentity(
    tournament,
    options,
  );
  const game = PokerGame.createMttTable({
    seats: tournament.tableSize,
    buyIn: tournament.buyIn,
    tournamentId: tournament.id,
    tournamentName: tournament.name,
    tableName,
    startTime: tournament.startedAt,
    level: tournament.level,
    speed: tournament.speed,
    schedule: tournament,
  });

  applyTournamentStateToTable(tournament, game);
  const table = {
    tableId: game.id,
    tableName,
    createdOrder,
    // Tables are only created once the tournament has started.
    createdAt: /** @type {string} */ (tournament.startedAt),
  };
  tournament.tables.push(table);
  games.set(game.id, game);
  return { table, game };
}

/**
 * Seats every remaining player at a new final table and closes the others.
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 * @param {{
 *   populatedTables: OpenTable[],
 *   openTables: OpenTable[],
 *   changedTables: Set<string>,
 *   playerMoves: import('./mtt-seating.js').PlayerMovedEvent[],
 *   now: () => string,
 * }} merge
 */
export function mergeIntoFinalTable(
  tournament,
  games,
  { populatedTables, openTables, changedTables, playerMoves, now },
) {
  const { game: finalGame } = createManagedTable(tournament, games, {
    finalTable: true,
  });
  changedTables.add(finalGame.id);

  const tablesInMoveOrder = [...populatedTables].sort(
    (a, b) => a.table.createdOrder - b.table.createdOrder,
  );

  for (const entry of tablesInMoveOrder) {
    const activeSeatIndexes = getActiveSeatIndexes(entry.game).sort(
      (a, b) => a - b,
    );
    for (const seatIndex of activeSeatIndexes) {
      playerMoves.push(
        movePlayer(tournament, entry.game, seatIndex, finalGame),
      );
    }
  }

  for (const entry of openTables) {
    changedTables.add(entry.game.id);
    entry.table.closedAt = now();
    clearTableWinner(entry.game);
    resetClosedTable(entry.game);
    applyTournamentStateToTable(tournament, entry.game);
  }
}
