/**
 * Tournament Summary (OTS format) generation
 * Follows the Open Tournament Summary specification v1.1.5
 * https://ts-specs.handhistory.org/
 */

import { writeTournamentSummary } from "./hand-history/io.js";
import * as Seat from "./seat.js";
import { toDollars } from "./hand-history/to-cents.js";
import * as Tournament from "../../shared/tournament.js";
import { ticksToSeconds } from "../../shared/duration.js";
import { calculatePrizePool } from "../mtt-rebuy-policy.js";

/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('./seat.js').OccupiedSeat} OccupiedSeat
 * @typedef {import('../mtt.js').ManagedTournament} ManagedTournament
 */

/**
 * @typedef {object} TournamentPlayer
 * @property {string} id - Player ID
 * @property {string} [name] - Player display name
 * @property {number} seatIndex - Seat index (0-based)
 */

/**
 * @typedef {object} Elimination
 * @property {string} playerId - Player ID
 * @property {number} position - Finishing position (e.g., 6 for 6th place)
 */

/**
 * @typedef {object} TournamentRecorder
 * @property {string} gameId
 * @property {string} startTime - ISO8601 start time
 * @property {TournamentPlayer[]} players - All players who joined
 * @property {Elimination[]} eliminations - Elimination order
 */

/**
 * @typedef {object} OTSFinish
 * @property {string} player_name
 * @property {number} finish_position
 * @property {boolean} still_playing
 * @property {number} prize
 */

/**
 * @typedef {object} OTSRebuy
 * @property {string} player_name
 * @property {number} rebuys
 */

/**
 * @typedef {object} OTSSummary
 * @property {string} spec_version
 * @property {string} site_name
 * @property {string} network_name
 * @property {string} internal_version
 * @property {string} tournament_number
 * @property {string} tournament_name
 * @property {string} start_date_utc
 * @property {string} end_date_utc
 * @property {string} currency
 * @property {number} buyin_amount
 * @property {number} fee_amount
 * @property {number} initial_stack
 * @property {"STT"|"MTT"} type
 * @property {string[]} flags
 * @property {{ type: string, round_time: import('../../shared/duration.js').Seconds }} speed
 * @property {number} prize_pool
 * @property {number} player_count
 * @property {OTSFinish[]} tournament_finishes_and_winnings
 * @property {number} [rebuy_cost]
 * @property {OTSRebuy[]} [tournament_rebuys]
 */

/**
 * @typedef {object} OTSSummaryInput
 * @property {string} tournamentNumber
 * @property {string} tournamentName
 * @property {string} startDateUtc
 * @property {string} endDateUtc
 * @property {Cents} buyIn
 * @property {Cents} prizePool
 * @property {Cents} initialStack
 * @property {"STT"|"MTT"} type
 * @property {string[]} flags
 * @property {number} playerCount
 * @property {OTSFinish[]} finishes
 * @property {import('../../shared/duration.js').Ticks} roundTimeTicks
 * @property {import('../../shared/tournament.js').MttSpeed} speed
 * @property {{ cost: Cents, entries: OTSRebuy[] }} [rebuys]
 */

/** @type {Map<string, TournamentRecorder>} */
const recorders = new Map();

/**
 * @param {{ position: number, amount: Cents }[]} prizes
 * @returns {Map<number, number>}
 */
function buildPrizeByPosition(prizes) {
  return new Map(
    prizes.map((prize) => [prize.position, toDollars(prize.amount)]),
  );
}

/**
 * @param {string} playerId
 * @param {number} finishPosition
 * @param {Map<number, number>} prizeByPosition
 * @returns {OTSFinish}
 */
function buildFinish(playerId, finishPosition, prizeByPosition) {
  return {
    player_name: playerId,
    finish_position: finishPosition,
    still_playing: false,
    prize: prizeByPosition.get(finishPosition) ?? 0,
  };
}

/**
 * @param {OTSSummaryInput} input
 * @returns {OTSSummary}
 */
function buildSummary(input) {
  /** @type {OTSSummary} */
  const summary = {
    spec_version: "1.1.5",
    site_name: "Pluton Poker",
    network_name: "Pluton Poker",
    internal_version: "1.1.5",
    tournament_number: input.tournamentNumber,
    tournament_name: input.tournamentName,
    start_date_utc: input.startDateUtc,
    end_date_utc: input.endDateUtc,
    currency: "USD",
    buyin_amount: toDollars(input.buyIn),
    fee_amount: 0,
    initial_stack: toDollars(input.initialStack),
    type: input.type,
    flags: input.flags,
    speed: {
      type: input.speed,
      round_time: ticksToSeconds(input.roundTimeTicks),
    },
    prize_pool: toDollars(input.prizePool),
    player_count: input.playerCount,
    tournament_finishes_and_winnings: [...input.finishes].sort(
      (a, b) => a.finish_position - b.finish_position,
    ),
  };

  if (input.rebuys) {
    summary.rebuy_cost = toDollars(input.rebuys.cost);
    summary.tournament_rebuys = input.rebuys.entries;
  }

  return summary;
}

/**
 * Starts tracking a tournament
 * Called when the first hand of the tournament starts
 * @param {Game} game
 */
export function startTournament(game) {
  if (!game.tournament || game.tournament.kind !== "sitngo") return;

  if (recorders.has(game.id)) return;

  /** @type {TournamentRecorder} */
  const recorder = {
    gameId: game.id,
    startTime: /** @type {string} */ (game.tournament.startTime),
    players: [],
    eliminations: [],
  };
  recorders.set(game.id, recorder);
  for (const [i, seat] of game.seats.entries()) {
    if (!seat.empty) {
      recorder.players.push({
        id: seat.player.id,
        name: seat.player.name,
        seatIndex: i,
      });
      // A game brought back from its save already placed its busted players.
      if (seat.bustedPosition !== undefined) {
        recorder.eliminations.push({
          playerId: seat.player.id,
          position: seat.bustedPosition,
        });
      }
    }
  }
}

/**
 * Records a player elimination
 * Called when a player busts out (stack = 0)
 * @param {Game} game
 * @param {OccupiedSeat} seat - The busted seat
 * @param {number} position - Finishing position (e.g., 6 for 6th place)
 */
export function recordElimination(game, seat, position) {
  const recorder = /** @type {TournamentRecorder} */ (recorders.get(game.id));
  recorder.eliminations.push({
    playerId: seat.player.id,
    position,
  });
}

/**
 * Builds finish entries for eliminated players
 * @param {TournamentRecorder} recorder
 * @param {Map<number, number>} prizeByPosition - Map of position -> prize in dollars
 * @returns {OTSFinish[]}
 */
function buildEliminatedFinishes(recorder, prizeByPosition) {
  return recorder.eliminations.map((elimination) => {
    return buildFinish(
      elimination.playerId,
      elimination.position,
      prizeByPosition,
    );
  });
}

/**
 * @param {Game} game
 * @param {import('./seat-index.js').SeatIndex} winnerSeatIndex
 * @param {Map<number, number>} prizeByPosition - Map of position -> prize in dollars
 * @returns {OTSFinish}
 */
function buildWinnerFinish(game, winnerSeatIndex, prizeByPosition) {
  const winnerSeat = Seat.occupiedAt(game.seats, winnerSeatIndex);
  return buildFinish(winnerSeat.player.id, 1, prizeByPosition);
}

/**
 * Builds the OTS summary object
 * @param {TournamentRecorder} recorder
 * @param {import('./game.js').ActiveSitAndGoGame} game
 * @param {import('./seat-index.js').SeatIndex} winnerSeatIndex
 * @returns {OTSSummary}
 */
function buildOTSSummary(recorder, game, winnerSeatIndex) {
  const endTime = new Date().toISOString();
  const tournament = game.tournament;

  const buyIn = tournament.buyIn;
  const playerCount = recorder.players.length;
  const prizePool = playerCount * buyIn;
  const prizeByPosition = buildPrizeByPosition(
    Tournament.calculatePrizes(playerCount, buyIn),
  );

  const finishes = [
    ...buildEliminatedFinishes(recorder, prizeByPosition),
    buildWinnerFinish(game, winnerSeatIndex, prizeByPosition),
  ];

  return buildSummary({
    tournamentNumber: recorder.gameId,
    tournamentName: tournament.name,
    startDateUtc: recorder.startTime,
    endDateUtc: endTime,
    buyIn,
    prizePool,
    initialStack: Tournament.INITIAL_STACK,
    type: "STT",
    flags: ["SNG"],
    playerCount,
    finishes,
    roundTimeTicks: tournament.levelDurationTicks,
    speed: tournament.speed,
  });
}

/**
 * @param {ManagedTournament} tournament
 * @param {Map<number, number>} prizeByPosition
 * @returns {OTSFinish[]}
 */
function buildManagedTournamentFinishes(tournament, prizeByPosition) {
  return [...tournament.entrants.values()].map(({ playerId, state }) => {
    const { finishPosition } =
      /** @type {Extract<import('../mtt.js').EntrantState, { finishPosition: number }>} */ (
        state
      );
    return buildFinish(playerId, finishPosition, prizeByPosition);
  });
}

/**
 * @param {ManagedTournament} tournament
 * @returns {OTSSummary}
 */
function buildManagedTournamentSummary(tournament) {
  const endTime = /** @type {string} */ (tournament.endedAt);
  const playerCount = tournament.entrants.size;
  const prizePool = calculatePrizePool(tournament);
  const prizeByPosition = buildPrizeByPosition(
    Tournament.calculatePrizesFromPool(playerCount, prizePool),
  );
  const rebuys = [...tournament.entrants.values()]
    .filter((entrant) => entrant.rebuysUsed > 0)
    .map((entrant) => ({
      player_name: entrant.playerId,
      rebuys: entrant.rebuysUsed,
    }));
  const rebuysEnabled = tournament.maxRebuys > 0;

  return buildSummary({
    tournamentNumber: tournament.id,
    tournamentName: tournament.name,
    startDateUtc: /** @type {string} */ (tournament.startedAt),
    endDateUtc: endTime,
    buyIn: tournament.buyIn,
    prizePool,
    initialStack: tournament.initialStack,
    type: "MTT",
    flags: rebuysEnabled ? ["Re-Entry"] : [],
    roundTimeTicks: tournament.levelDurationTicks,
    speed: tournament.speed,
    playerCount,
    finishes: buildManagedTournamentFinishes(tournament, prizeByPosition),
    ...(rebuysEnabled
      ? { rebuys: { cost: tournament.buyIn, entries: rebuys } }
      : {}),
  });
}

/**
 * Finalizes the tournament and writes the OTS file
 * Called when a winner is detected
 * @param {Game} game
 * @param {import('./seat-index.js').SeatIndex} winnerSeatIndex
 */
export async function finalizeTournament(game, winnerSeatIndex) {
  const recorder = /** @type {TournamentRecorder} */ (recorders.get(game.id));
  const summary = buildOTSSummary(
    recorder,
    /** @type {import('./game.js').ActiveSitAndGoGame} */ (game),
    winnerSeatIndex,
  );

  await writeTournamentSummary(game.id, summary);

  // Clean up recorder
  recorders.delete(game.id);
}

/**
 * Finalizes a managed multi-table tournament and writes the OTS file.
 * @param {ManagedTournament} tournament
 */
export async function finalizeManagedTournament(tournament) {
  await writeTournamentSummary(
    tournament.id,
    buildManagedTournamentSummary(tournament),
  );
}

/**
 * Clears the recorder for a game (for testing)
 * @param {string} gameId
 */
export function clearRecorder(gameId) {
  recorders.delete(gameId);
}

/**
 * Gets the recorder for testing purposes
 * @param {string} gameId
 * @returns {TournamentRecorder|undefined}
 */
export function getRecorderForTest(gameId) {
  return recorders.get(gameId);
}
