import * as Actions from "./actions.js";
import * as HandHistory from "./hand-history/index.js";
import * as Seat from "./seat.js";
import * as TournamentSummary from "./tournament-summary.js";
import { findSeatIndex } from "./seat-index.js";

/**
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('./showdown.js').PotResult} PotResult
 * @typedef {import('./hand-history/index.js').OHHHand} OHHHand
 * @typedef {{ handNumber: number, potResults: PotResult[], historyHand: OHHHand }} FinalizedHand
 */

/**
 * @param {Game} game
 */
export function sitOutDisconnectedPlayers(game) {
  for (const seat of game.seats) {
    if (!seat.empty && seat.disconnected && !seat.sittingOut) {
      seat.sittingOut = true;
    }
  }
}

/**
 * @param {Game} game
 * @returns {FinalizedHand}
 */
export function finalizePendingHandHistory(game) {
  const handNumber = game.handNumber;
  const potResults = /** @type {PotResult[]} */ (game.pendingHandHistory);
  delete game.pendingHandHistory;
  return {
    handNumber,
    potResults,
    historyHand: HandHistory.captureHand(game, potResults, handNumber),
  };
}

/**
 * Takes the finished hand off the table just before the next one, so players
 * see the cards go before new ones arrive.
 * @param {Game} game
 */
export function clearTable(game) {
  game.board.cards = [];
  delete game.winnerMessage;
  for (const seat of game.seats) {
    if (!seat.empty) Seat.clearHand(seat);
  }
}

/**
 * @param {Game} game
 * @returns {number}
 */
function countPlayersAliveForNextHand(game) {
  return game.tournament?.active
    ? Actions.countAlivePlayersWithChips(game)
    : Actions.countPlayersWithChips(game);
}

/**
 * @param {Game} game
 * @returns {FinalizedHand | undefined}
 */
export function autoStartNextHand(game) {
  sitOutDisconnectedPlayers(game);

  const playersWithChips = countPlayersAliveForNextHand(game);
  if (
    game.tournament?.kind === "sitngo" &&
    game.tournament.winner === undefined &&
    playersWithChips === 1
  ) {
    const handData = game.pendingHandHistory
      ? finalizePendingHandHistory(game)
      : undefined;
    const winnerIndex = findSeatIndex(
      game.seats,
      (seat) => !seat.empty && seat.stack > 0,
    );
    if (winnerIndex === undefined) throw new Error("no player has chips");
    game.tournament.winner = winnerIndex;
    game.running = false;
    const winnerSeat = /** @type {Seat.OccupiedSeat} */ (
      game.seats[winnerIndex]
    );
    winnerSeat.sittingOut = true;
    winnerSeat.pendingSitOut = false;
    TournamentSummary.finalizeTournament(game);
    return handData;
  }

  if (Actions.canDealHand(game)) {
    game.countdown = 5;
    return;
  }

  return game.pendingHandHistory ? finalizePendingHandHistory(game) : undefined;
}
