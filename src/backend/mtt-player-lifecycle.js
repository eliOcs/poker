import * as Seat from "./poker/seat.js";
import * as TableLog from "./poker/table-log.js";
import { seatEntries } from "./poker/seat-index.js";

/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 * @typedef {import('./mtt.js').TournamentEntrant} TournamentEntrant
 * @typedef {{ seat: import('./poker/seat.js').OccupiedSeat, entrant: TournamentEntrant, seatIndex: import('./poker/seat-index.js').SeatIndex }} BustedEntrant
 */

/**
 * Synchronizes occupied seats to their entrants and returns newly busted
 * entrants in deterministic seat order.
 *
 * @param {ManagedTournament} tournament
 * @param {Game} game
 * @returns {BustedEntrant[]}
 */
export function collectBustedEntrants(tournament, game) {
  /** @type {BustedEntrant[]} */
  const bustedEntrants = [];

  for (const [seatIndex, seat] of seatEntries(game.seats)) {
    if (seat.empty) continue;

    const entrant = /** @type {import('./mtt.js').TournamentEntrant} */ (
      tournament.entrants.get(seat.player.id)
    );

    entrant.name = seat.player.name ?? entrant.name;
    entrant.handsPlayed = seat.handsPlayed;

    if (seat.stack > 0) {
      delete seat.bustedPosition;
      entrant.state = { status: "seated", tableId: game.id, seatIndex };
      entrant.stack = seat.stack;
      continue;
    }

    if (entrant.state.status === "seated") {
      bustedEntrants.push({
        seat: seat,
        entrant,
        seatIndex,
      });
    }
  }

  return bustedEntrants;
}

/**
 * @param {Game} game
 * @param {BustedEntrant[]} bustedEntrants
 * @param {number} activeBefore
 */
export function eliminateBustedEntrants(game, bustedEntrants, activeBefore) {
  [...bustedEntrants]
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .forEach(({ seat, entrant, seatIndex }, index) => {
      const finishPosition = activeBefore - index;
      seat.bustedPosition = finishPosition;
      TableLog.logPlace(game, seatIndex, finishPosition);
      seat.stack = 0;
      seat.bet = 0;
      Seat.sitOut(seat);
      entrant.state = { status: "eliminated", finishPosition };
      entrant.stack = 0;
      game.seats[seatIndex] = Seat.empty();
    });
}
