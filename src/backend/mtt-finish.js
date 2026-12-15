import {
  applyTournamentStateToTable,
  clearTableWinner,
} from "./mtt-table-state.js";
import * as ActionClock from "./poker/action-clock.js";
import * as TournamentSummary from "./poker/tournament-summary.js";
import * as logger from "./logger.js";
import * as TableLog from "./poker/table-log.js";

/**
 * @param {import('./mtt.js').ManagedTournament} tournament
 * @param {Map<string, import('./poker/game.js').Game>} games
 * @param {(game: import('./poker/game.js').Game) => void} ensureTableTick
 * @param {() => string} now
 * @param {import('./mtt-seating.js').SeatedEntrant} resolvedWinner - the one seated contender left
 */
export function finishTournament(
  tournament,
  games,
  ensureTableTick,
  now,
  resolvedWinner,
) {
  const winnerSeat = resolvedWinner.state;
  /** @type {import('./mtt.js').TournamentEntrant} */
  const winner = resolvedWinner;

  const winnerEndedAt = now();
  winner.state = {
    status: "winner",
    finishPosition: 1,
    tableId: winnerSeat.tableId,
    seatIndex: winnerSeat.seatIndex,
  };
  tournament.status = "finished";
  tournament.entryPeriodOpen = false;
  tournament.endedAt = winnerEndedAt;

  for (const table of tournament.tables) {
    table.closedAt = tournament.endedAt;
    const game = /** @type {import('./poker/game.js').Game} */ (
      games.get(table.tableId)
    );
    clearTableWinner(game);
    applyTournamentStateToTable(tournament, game);
    if (game.tournament && winnerSeat.tableId === table.tableId) {
      game.tournament.winner = winnerSeat.seatIndex;
      TableLog.logPlace(game, winnerSeat.seatIndex, 1);
    }
    delete game.startingNextHand;
    delete game.countdown;
    ActionClock.reset(game.actionClock);
    ensureTableTick(game);
  }

  void TournamentSummary.finalizeManagedTournament(tournament).catch((err) => {
    logger.error("mtt summary write failed", {
      tournamentId: tournament.id,
      error: /** @type {Error} */ (err).message,
    });
  });
}
