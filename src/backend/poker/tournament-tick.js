/**
 * Sit-n-go tournament tick handler.
 * Delegates clock progression to the shared tournament-clock module.
 */

import { startBreak, tickClock, ticksToNextLevel } from "./tournament-clock.js";
import { ticksToSeconds } from "../../shared/duration.js";
import * as TableLog from "./table-log.js";

/**
 * @typedef {import('./game.js').Game} Game
 */

/**
 * @typedef {object} TournamentTickResult
 * @property {boolean} levelChanged - Whether blind level increased
 * @property {boolean} breakStarted - Whether break just started
 * @property {boolean} breakEnded - Whether break just ended
 * @property {number|undefined} completedLevel - Playing level completed on this tick
 * @property {boolean} tournamentEnded - Whether tournament has a winner
 */

/**
 * @returns {TournamentTickResult}
 */
function createEmptyResult() {
  return {
    levelChanged: false,
    breakStarted: false,
    breakEnded: false,
    completedLevel: undefined,
    tournamentEnded: false,
  };
}

/**
 * Syncs game blinds to match the current tournament level.
 * @param {Game} game
 * @param {import('./game.js').SitAndGoTournamentState} tournament
 */
function syncBlinds(game, tournament) {
  const blinds = tournament.blindLevels.find(
    ({ level }) => level === tournament.level,
  );
  if (!blinds) {
    throw new Error(`Sit & Go blind schedule has no level ${tournament.level}`);
  }
  game.blinds = { ante: blinds.ante, small: blinds.small, big: blinds.big };
}

/**
 * Process one tick of tournament state.
 * Called every tick during active sit-n-go play.
 * @param {Game} game
 * @returns {TournamentTickResult}
 */
export function tick(game) {
  const result = createEmptyResult();

  if (
    !game.tournament ||
    game.tournament.kind !== "sitngo" ||
    !game.tournament.startTime
  ) {
    return result;
  }

  if (game.tournament.winner !== undefined) {
    result.tournamentEnded = true;
    return result;
  }

  const canStartBreak = game.hand.phase === "waiting";
  const clockResult = tickClock(game.tournament, canStartBreak);

  result.levelChanged = clockResult.levelChanged;
  result.breakStarted = clockResult.breakStarted;
  result.breakEnded = clockResult.breakEnded;
  result.completedLevel = clockResult.completedLevel;

  if (clockResult.levelChanged) {
    syncBlinds(game, game.tournament);
    TableLog.logBlinds(game, game.tournament.level);
  }

  return result;
}

/**
 * Starts a pending break (called when a hand ends)
 * @param {Game} game
 * @returns {TournamentTickResult}
 */
export function startPendingBreak(game) {
  const result = createEmptyResult();
  const tournament = game.tournament;

  if (
    tournament?.breakPhase.kind !== "pending" ||
    tournament.kind !== "sitngo"
  ) {
    return result;
  }

  startBreak(tournament);
  result.breakStarted = true;

  return result;
}

/**
 * Get seconds remaining until next level or break end
 * @param {Game} game
 * @returns {import('../../shared/duration.js').Seconds|undefined}
 */
export function getTimeToNextLevel(game) {
  if (!game.tournament) return;

  return ticksToSeconds(ticksToNextLevel(game.tournament));
}

/**
 * Check if the tournament should tick (for keeping timer running)
 * @param {Game} game
 * @returns {boolean}
 */
export function shouldTournamentTick(game) {
  if (!game.tournament || game.tournament.kind !== "sitngo") return false;
  if (!game.tournament.startTime) return false;
  return true;
}
