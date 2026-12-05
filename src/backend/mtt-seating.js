import * as Seat from "./poker/seat.js";
import { findSeatIndex } from "./poker/seat-index.js";

/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 * @typedef {import('./mtt.js').TournamentEntrant} TournamentEntrant
 * @typedef {{ playerId: string, tournamentId: string, tableId: string, tableName: string }} PlayerMovedEvent
 */

/**
 * @param {ManagedTournament} tournament
 * @param {TournamentEntrant} entrant - seated
 * @returns {number}
 */
function getTableCreatedOrder(tournament, entrant) {
  const table = tournament.tables.find(
    (entry) => entry.tableId === entrant.tableId,
  );
  return /** @type {import('./mtt.js').ManagedTable} */ (table).createdOrder;
}

/**
 * A seated entrant always holds the seat it records.
 * @param {Map<string, Game>} games
 * @param {TournamentEntrant} entrant - seated
 * @returns {{ game: Game, seat: import("./poker/seat.js").OccupiedSeat }}
 */
export function getEntrantSeatContext(games, entrant) {
  const game = /** @type {Game} */ (
    games.get(/** @type {string} */ (entrant.tableId))
  );
  const seat = /** @type {import("./poker/seat.js").OccupiedSeat} */ (
    game.seats[/** @type {number} */ (entrant.seatIndex)]
  );
  return { game, seat };
}

/**
 * @param {Pick<ManagedTournament, "entrants">} tournament
 * @returns {TournamentEntrant[]}
 */
export function getWaitingEntrants(tournament) {
  return [...tournament.entrants.values()]
    .filter((entrant) => entrant.status === "registered")
    .sort((a, b) => a.registrationOrder - b.registrationOrder);
}

/**
 * @param {Pick<ManagedTournament, "entrants">} tournament
 * @param {Map<string, Game>} games
 * @returns {TournamentEntrant[]}
 */
export function getSeatedContenders(tournament, games) {
  return [...tournament.entrants.values()].filter((entrant) => {
    if (entrant.status !== "seated") {
      return false;
    }
    return getEntrantSeatContext(games, entrant).seat.stack > 0;
  });
}

/**
 * @param {Pick<ManagedTournament, "entrants">} tournament
 * @param {Map<string, Game>} games
 * @returns {TournamentEntrant[]}
 */
export function getRemainingEntrants(tournament, games) {
  const seatedContenderIds = new Set(
    getSeatedContenders(tournament, games).map((entrant) => entrant.playerId),
  );
  return [...tournament.entrants.values()]
    .filter(
      (entrant) =>
        entrant.status === "registered" ||
        entrant.status === "winner" ||
        seatedContenderIds.has(entrant.playerId),
    )
    .sort((a, b) => a.registrationOrder - b.registrationOrder);
}

/**
 * Eliminated players leave their seats empty.
 * @param {Game} game
 * @returns {import("./poker/seat-index.js").SeatIndex | undefined} undefined if the table is full
 */
export function findAvailableSeat(game) {
  return findSeatIndex(game.seats, (seat) => seat.empty);
}

/**
 * @param {Game} game
 * @param {TournamentEntrant} entrant
 * @param {number} seatIndex
 */
export function seatEntrantAtTable(game, entrant, seatIndex) {
  const seatedPlayer = Seat.occupied(
    {
      id: entrant.playerId,
      name: entrant.name,
      ...(entrant.avatarRevision
        ? { avatarRevision: entrant.avatarRevision }
        : {}),
    },
    entrant.stack,
    false,
  );
  seatedPlayer.handsPlayed = entrant.handsPlayed;
  seatedPlayer.disconnected = false;
  game.seats[seatIndex] = seatedPlayer;
  entrant.status = "seated";
  entrant.tableId = game.id;
  entrant.seatIndex = seatIndex;
}

/**
 * Every player with chips at a tournament table is a seated entrant.
 * @param {Game} game
 * @returns {number[]}
 */
export function getActiveSeatIndexes(game) {
  return game.seats.flatMap((seat, seatIndex) =>
    !seat.empty && seat.stack > 0 ? [seatIndex] : [],
  );
}

/**
 * @param {Pick<ManagedTournament, "id" | "entrants">} tournament
 * @param {Game} sourceGame
 * @param {number} sourceSeatIndex
 * @param {Game} destinationGame
 * @returns {PlayerMovedEvent}
 */
export function movePlayer(
  tournament,
  sourceGame,
  sourceSeatIndex,
  destinationGame,
) {
  const sourceSeat = /** @type {import('./poker/seat.js').OccupiedSeat} */ (
    sourceGame.seats[sourceSeatIndex]
  );
  // Callers move players only to a table with a free seat.
  const destinationSeatIndex = /** @type {number} */ (
    findAvailableSeat(destinationGame)
  );
  const entrant = /** @type {TournamentEntrant} */ (
    tournament.entrants.get(sourceSeat.player.id)
  );

  const movedSeat = Seat.occupied(
    {
      id: sourceSeat.player.id,
      name: sourceSeat.player.name,
      ...(sourceSeat.player.avatarRevision
        ? { avatarRevision: sourceSeat.player.avatarRevision }
        : {}),
    },
    sourceSeat.stack,
    false,
  );
  movedSeat.handsPlayed = sourceSeat.handsPlayed;
  movedSeat.disconnected = false;

  destinationGame.seats[destinationSeatIndex] = movedSeat;
  sourceGame.seats[sourceSeatIndex] = Seat.empty();

  entrant.tableId = destinationGame.id;
  entrant.seatIndex = destinationSeatIndex;
  entrant.stack = movedSeat.stack;
  entrant.status = "seated";

  return {
    playerId: sourceSeat.player.id,
    tournamentId: tournament.id,
    tableId: destinationGame.id,
    tableName: /** @type {string} */ (destinationGame.tableName),
  };
}

/**
 * @param {ManagedTournament} tournament
 * @param {TournamentEntrant} a
 * @param {TournamentEntrant} b
 * @returns {number}
 */
export function compareForcedFinishEntrants(tournament, a, b) {
  if (a.stack !== b.stack) {
    return b.stack - a.stack;
  }
  const tableOrderCompare =
    getTableCreatedOrder(tournament, a) - getTableCreatedOrder(tournament, b);
  if (tableOrderCompare !== 0) {
    return tableOrderCompare;
  }
  // Two seated entrants at one table hold different seats.
  return (
    /** @type {number} */ (a.seatIndex) - /** @type {number} */ (b.seatIndex)
  );
}
