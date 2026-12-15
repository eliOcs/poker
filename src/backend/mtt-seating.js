import * as Seat from "./poker/seat.js";
import * as TableLog from "./poker/table-log.js";
import { findSeatIndex, seatEntries } from "./poker/seat-index.js";

/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 * @typedef {import('./mtt.js').TournamentEntrant} TournamentEntrant
 * @typedef {{ playerId: string, tournamentId: string, tableId: string, tableName: string }} PlayerMovedEvent
 */

/**
 * @typedef {import('./mtt.js').EntrantSeat} EntrantSeat
 * @typedef {TournamentEntrant & { state: { status: "seated" } & EntrantSeat }} SeatedEntrant
 */

/**
 * The seat an entrant holds: a seated one's, or the winner's until the
 * tables close. A winner recovered from its summary holds none.
 * @param {import('./mtt.js').EntrantState} state
 * @returns {EntrantSeat | undefined}
 */
export function getEntrantSeat(state) {
  if (state.status === "seated") return state;
  if (state.status === "winner" && state.seatIndex !== undefined) {
    return { tableId: state.tableId, seatIndex: state.seatIndex };
  }
  return undefined;
}

/**
 * An entrant always holds the seat it records.
 * @param {Map<string, Game>} games
 * @param {EntrantSeat} entrantSeat
 * @returns {{ game: Game, seat: import("./poker/seat.js").OccupiedSeat }}
 */
export function getEntrantSeatContext(games, { tableId, seatIndex }) {
  const game = /** @type {Game} */ (games.get(tableId));
  const seat = Seat.occupiedAt(game.seats, seatIndex);
  return { game, seat };
}

/**
 * Shows the player at their seat under the entrant's name and avatar.
 * @param {import("./poker/seat.js").OccupiedSeat} seat
 * @param {TournamentEntrant} entrant
 */
export function showEntrantAtSeat(seat, entrant) {
  seat.player.name = entrant.name;
  if (entrant.avatarRevision) {
    seat.player.avatarRevision = entrant.avatarRevision;
  } else {
    delete seat.player.avatarRevision;
  }
}

/**
 * @param {Pick<ManagedTournament, "entrants">} tournament
 * @returns {TournamentEntrant[]}
 */
export function getWaitingEntrants(tournament) {
  return [...tournament.entrants.values()]
    .filter((entrant) => entrant.state.status === "registered")
    .sort((a, b) => a.registrationOrder - b.registrationOrder);
}

/**
 * @param {Pick<ManagedTournament, "entrants">} tournament
 * @param {Map<string, Game>} games
 * @returns {SeatedEntrant[]}
 */
export function getSeatedContenders(tournament, games) {
  return [...tournament.entrants.values()].filter(
    /** @returns {entrant is SeatedEntrant} */
    (entrant) =>
      entrant.state.status === "seated" &&
      getEntrantSeatContext(games, entrant.state).seat.stack > 0,
  );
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
        entrant.state.status === "registered" ||
        entrant.state.status === "winner" ||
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
 * @param {SeatIndex} seatIndex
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
  entrant.state = { status: "seated", tableId: game.id, seatIndex };
}

/**
 * Every player with chips at a tournament table is a seated entrant.
 * @param {Game} game
 * @returns {SeatIndex[]}
 */
export function getActiveSeatIndexes(game) {
  return [...seatEntries(game.seats)].flatMap(([seatIndex, seat]) =>
    !seat.empty && seat.stack > 0 ? [seatIndex] : [],
  );
}

/**
 * @param {Pick<ManagedTournament, "id" | "entrants">} tournament
 * @param {Game} sourceGame
 * @param {SeatIndex} sourceSeatIndex
 * @param {Game} destinationGame
 * @returns {PlayerMovedEvent}
 */
export function movePlayer(
  tournament,
  sourceGame,
  sourceSeatIndex,
  destinationGame,
) {
  const sourceSeat = Seat.occupiedAt(sourceGame.seats, sourceSeatIndex);
  // Callers move players only to a table with a free seat.
  const destinationSeatIndex = /** @type {SeatIndex} */ (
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
  TableLog.logSeatChange(destinationGame, destinationSeatIndex, "join");
  TableLog.logMove(
    sourceGame,
    sourceSeatIndex,
    /** @type {string} */ (destinationGame.tableName),
  );
  sourceGame.seats[sourceSeatIndex] = Seat.empty();

  entrant.state = {
    status: "seated",
    tableId: destinationGame.id,
    seatIndex: destinationSeatIndex,
  };
  entrant.stack = movedSeat.stack;

  return {
    playerId: sourceSeat.player.id,
    tournamentId: tournament.id,
    tableId: destinationGame.id,
    tableName: /** @type {string} */ (destinationGame.tableName),
  };
}
