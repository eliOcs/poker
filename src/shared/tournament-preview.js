/**
 * What a link to a tournament tells anyone: how it is played, and how far
 * it has got.
 * @typedef {import("../backend/mtt.js").ManagedTournamentView} ManagedTournamentView
 * @typedef {import("../backend/poker/types.js").Cents} Cents
 * @typedef {{ id: string, name: string, ownerName?: string, buyIn: Cents, prizePool: Cents, tableSize: number, speed: import("./tournament.js").MttSpeed, maxRebuys: number, entrants: number, playersLeft: number, lateRegistration: boolean }} TournamentDetails
 * @typedef {TournamentDetails & ({ status: "registration" | "running", winner?: undefined } | { status: "finished", winner: string })} TournamentPreview
 */

/**
 * @param {ManagedTournamentView} view
 * @returns {TournamentPreview}
 */
export function summarizeTournament(view) {
  /** @type {TournamentDetails} */
  const details = {
    id: view.id,
    name: view.name,
    ...(view.owner.name === undefined ? {} : { ownerName: view.owner.name }),
    buyIn: view.buyIn,
    prizePool: view.prizePool,
    tableSize: view.tableSize,
    speed: view.speed,
    maxRebuys: view.maxRebuys,
    entrants: view.entrants.length,
    playersLeft: view.entrants.filter(({ status }) => status !== "eliminated")
      .length,
    lateRegistration: view.status === "running" && view.entryPeriodOpen,
  };
  if (view.status !== "finished") return { ...details, status: view.status };
  // A finished tournament has its winner.
  const winner = /** @type {ManagedTournamentView["entrants"][number]} */ (
    view.entrants.find(({ status }) => status === "winner")
  );
  return { ...details, status: "finished", winner: winner.name ?? "A player" };
}
