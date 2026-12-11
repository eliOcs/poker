/**
 * What a link to a cash table or a Sit & Go tells anyone: its stakes or
 * buy-in, its seats and who sits in them.
 * @typedef {import("./poker/types.js").Cents} Cents
 * @typedef {{ seats: number, players: string[] }} TableSeats
 * @typedef {TableSeats & { kind: "cash", stakes: { small: Cents, big: Cents } }} CashTableSummary
 * @typedef {TableSeats & { kind: "sitngo", buyIn: Cents, speed: import("../shared/tournament.js").TournamentSpeed, playersLeft: number } & ({ status: "waiting" | "playing", winner?: undefined } | { status: "finished", winner: string })} SitAndGoSummary
 * @typedef {CashTableSummary | SitAndGoSummary} TableSummary
 */

/**
 * @param {import("./poker/game.js").CashGame | import("./poker/game.js").SitAndGoGame} game
 * @returns {TableSummary}
 */
export function summarizeTable(game) {
  /** @param {number} index */
  const nameAt = (index) => {
    const seat = /** @type {import("./poker/seat.js").OccupiedSeat} */ (
      game.seats[index]
    );
    return seat.player.name ?? `Seat ${index + 1}`;
  };
  const occupied = game.seats.flatMap((seat, index) =>
    seat.empty ? [] : [{ seat, index }],
  );
  const seats = {
    seats: game.seats.length,
    players: occupied.map(({ index }) => nameAt(index)),
  };
  if (game.kind === "cash") {
    const { small, big } = game.blinds;
    return { ...seats, kind: "cash", stakes: { small, big } };
  }
  // A Sit & Go has its tournament from the start.
  const tournament =
    /** @type {import("./poker/game.js").SitAndGoTournamentState} */ (
      game.tournament
    );
  const sitAndGo = {
    ...seats,
    kind: /** @type {const} */ ("sitngo"),
    buyIn: tournament.buyIn,
    speed: tournament.speed,
    playersLeft: occupied.filter(
      ({ seat }) => seat.bustedPosition === undefined,
    ).length,
  };
  if (tournament.winner !== undefined) {
    return {
      ...sitAndGo,
      status: "finished",
      winner: nameAt(tournament.winner),
    };
  }
  return {
    ...sitAndGo,
    status: tournament.startTime === undefined ? "waiting" : "playing",
  };
}
