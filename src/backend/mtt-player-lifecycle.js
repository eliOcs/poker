import * as Seat from "./poker/seat.js";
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
      entrant.status = "seated";
      entrant.stack = seat.stack;
      entrant.tableId = game.id;
      entrant.seatIndex = seatIndex;
      continue;
    }

    if (entrant.status === "seated") {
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
      seat.stack = 0;
      seat.bet = 0;
      seat.sittingOut = true;
      entrant.status = "eliminated";
      entrant.stack = 0;
      delete entrant.tableId;
      delete entrant.seatIndex;
      entrant.finishPosition = finishPosition;
      game.seats[seatIndex] = Seat.empty();
    });
}
