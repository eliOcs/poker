import {
  applyTournamentStateToTable,
  clearTableWinner,
} from "./mtt-table-state.js";
import * as ActionClock from "./poker/action-clock.js";
import { seatIndex } from "./poker/seat-index.js";
import { getEntrantSeatContext } from "./mtt-seating.js";
import * as TournamentSummary from "./poker/tournament-summary.js";
import * as logger from "./logger.js";

/**
 * @param {import('./mtt.js').ManagedTournament} tournament
 * @param {Map<string, import('./poker/game.js').Game>} games
 * @param {(game: import('./poker/game.js').Game) => void} ensureTableTick
 * @param {() => string} now
 * @param {import('./mtt.js').TournamentEntrant} resolvedWinner - the one seated contender left
 */
export function finishTournament(
  tournament,
  games,
  ensureTableTick,
  now,
  resolvedWinner,
) {
  const winnerSeatContext = getEntrantSeatContext(games, resolvedWinner);

  const winnerEndedAt = now();
  resolvedWinner.status = "winner";
  resolvedWinner.finishPosition = 1;
  resolvedWinner.tableId = winnerSeatContext.game.id;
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
    if (
      game.tournament &&
      resolvedWinner.tableId === table.tableId &&
      resolvedWinner.seatIndex !== undefined
    ) {
      game.tournament.winner = seatIndex(resolvedWinner.seatIndex);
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
