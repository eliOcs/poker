import {
  applyTournamentStateToTable,
  clearTableWinner,
} from "./mtt-table-state.js";
import * as ActionClock from "./poker/action-clock.js";
import {
  compareForcedFinishEntrants,
  getEntrantSeatContext,
} from "./mtt-seating.js";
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
  const activeEntrants = [...tournament.entrants.values()].filter(
    (entrant) => entrant.status === "seated",
  );

  const forcedEliminations = activeEntrants
    .filter((entrant) => entrant.playerId !== resolvedWinner.playerId)
    .sort((a, b) => compareForcedFinishEntrants(tournament, a, b));

  forcedEliminations.forEach((entrant, index) => {
    const finishPosition = index + 2;
    const seatContext = getEntrantSeatContext(games, entrant);
    if (seatContext) {
      seatContext.seat.bustedPosition = finishPosition;
      seatContext.seat.stack = 0;
      seatContext.seat.bet = 0;
      seatContext.seat.sittingOut = true;
    }
    entrant.status = "eliminated";
    entrant.stack = 0;
    delete entrant.tableId;
    delete entrant.seatIndex;
    entrant.finishPosition = finishPosition;
  });

  const winnerSeatContext =
    /** @type {{ game: import('./poker/game.js').Game }} */ (
      getEntrantSeatContext(games, resolvedWinner)
    );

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
      game.tournament.winner = resolvedWinner.seatIndex;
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
