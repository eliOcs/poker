import * as Actions from "./actions.js";
import * as HandHistory from "./hand-history/index.js";
import * as Seat from "./seat.js";
import * as TournamentSummary from "./tournament-summary.js";
import { findSeatIndex, seatIndex } from "./seat-index.js";
import * as TableLog from "./table-log.js";
import { HAND_COUNTDOWN_TICKS } from "./game-constants.js";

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
  for (const [index, seat] of game.seats.entries()) {
    if (!seat.empty && seat.disconnected && !Seat.isSittingOut(seat)) {
      Seat.sitOut(seat);
      TableLog.logSeatChange(game, seatIndex(index), "sitOut");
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
 * @param {Game} game
 * @returns {boolean}
 */
function hasOpenCardChoice(game) {
  return game.seats.some(
    (seat) => !seat.empty && Seat.isOpenCardChoice(seat.disclosure),
  );
}

/**
 * Ends the show-or-muck choices still open as mucks.
 * @param {Game} game
 */
function muckOpenCardChoices(game) {
  for (const seat of game.seats) {
    if (seat.empty || !Seat.isOpenCardChoice(seat.disclosure)) continue;
    seat.disclosure = { kind: "mucked" };
    HandHistory.recordShowdown(game.id, seat.player.id, seat.cards, false);
  }
}

/**
 * Finalizes the hand once it has finished completely: every player has made
 * their show-or-muck choice and no next hand is counting down to do it.
 * @param {Game} game
 * @returns {FinalizedHand | undefined}
 */
export function finalizeFinishedHand(game) {
  if (
    game.pendingHandHistory === undefined ||
    game.countdown !== undefined ||
    hasOpenCardChoice(game)
  ) {
    return;
  }
  return finalizePendingHandHistory(game);
}

/**
 * Finalizes the last hand of a table that is closing, ending open choices as
 * mucks.
 * @param {Game} game
 * @returns {FinalizedHand | undefined}
 */
export function closeHand(game) {
  muckOpenCardChoices(game);
  return game.pendingHandHistory ? finalizePendingHandHistory(game) : undefined;
}

/**
 * Takes the finished hand off the table just before the next one, so players
 * see the cards go before new ones arrive. Choices still open end as mucks.
 * @param {Game} game
 */
export function clearTable(game) {
  muckOpenCardChoices(game);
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
  return game.tournament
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
    const handData = finalizeFinishedHand(game);
    const winnerIndex = /** @type {import('./seat-index.js').SeatIndex} */ (
      findSeatIndex(game.seats, (seat) => !seat.empty && seat.stack > 0)
    );
    game.tournament.winner = winnerIndex;
    game.running = false;
    const winnerSeat = Seat.occupiedAt(game.seats, winnerIndex);
    Seat.sitOut(winnerSeat);
    TableLog.logPlace(game, winnerIndex, 1);
    TournamentSummary.finalizeTournament(game, winnerIndex);
    return handData;
  }

  if (Actions.canDealHand(game)) {
    game.countdown = HAND_COUNTDOWN_TICKS;
    return;
  }

  return finalizeFinishedHand(game);
}
