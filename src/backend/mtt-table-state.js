import * as PokerGame from "./poker/game.js";
import * as TableLog from "./poker/table-log.js";
import * as ActionClock from "./poker/action-clock.js";
import * as Seat from "./poker/seat.js";
import * as Tournament from "../shared/tournament.js";
import { ticksToNextLevel } from "./poker/tournament-clock.js";
import { HAND_COUNTDOWN_TICKS } from "./poker/game-constants.js";

/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./mtt.js').ManagedTournament} ManagedTournament
 */

/**
 * @param {ManagedTournament} tournament
 * @param {Game} game
 */
export function applyTournamentStateToTable(tournament, game) {
  if (game.kind !== "mtt" || game.tournament?.kind !== "mtt") {
    throw new Error("managed tournament state requires an MTT table");
  }

  const levelChanged = game.tournament.level !== tournament.level;
  const blinds = /** @type {(typeof tournament.blindLevels)[number]} */ (
    tournament.blindLevels.find(({ level }) => level === tournament.level)
  );
  game.blinds = {
    ante: blinds.ante,
    small: blinds.small,
    big: blinds.big,
  };
  game.tournament.level = tournament.level;
  if (levelChanged) TableLog.logBlinds(game, tournament.level);
  game.tournament.levelTicks = tournament.levelTicks;
  game.tournament.breakPhase = { ...tournament.breakPhase };
  game.tournament.startTime = tournament.startedAt ?? undefined;
  game.tournament.name = tournament.name;
  game.tournament.buyIn = tournament.buyIn;
  game.tournament.initialStack = tournament.initialStack;
  game.tournament.speed = tournament.speed;
  game.tournament.competitionId = tournament.id;
  game.tournament.lastRebuyLevel = Tournament.getLastRebuyLevel(tournament);
  Object.assign(game.tournament, Tournament.copyTournamentSchedule(tournament));
}

/**
 * @param {Game} game
 * @returns {boolean}
 */
export function isHandSettled(game) {
  return (
    game.hand.phase === "waiting" &&
    game.collectingBets === undefined &&
    game.runout === undefined
  );
}

/**
 * @param {Game} game
 * @returns {boolean}
 */
export function isTableReadyForNextHand(game) {
  return (
    isHandSettled(game) &&
    game.pendingHandHistory === undefined &&
    !game.pendingRebuyDecision?.entries.some(
      (entry) => entry.resolution === undefined,
    )
  );
}

/**
 * @param {Game} game
 * @returns {boolean}
 */
export function isTableReadyForRebalance(game) {
  return isTableReadyForNextHand(game);
}

/**
 * @param {Game} game
 * @returns {number}
 */
export function countActivePlayers(game) {
  return game.seats.filter((seat) => !seat.empty && seat.stack > 0).length;
}

/**
 * @param {ManagedTournament} tournament
 * @returns {number}
 */
export function countRemainingEntrants(tournament) {
  let count = 0;
  for (const entrant of tournament.entrants.values()) {
    if (
      entrant.state.status === "registered" ||
      entrant.state.status === "seated" ||
      entrant.state.status === "winner"
    ) {
      count += 1;
    }
  }
  return count;
}

/**
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 * @returns {boolean}
 */
export function canCoordinateTournament(tournament, games) {
  return tournament.tables.every((table) => {
    const game = /** @type {Game} */ (games.get(table.tableId));
    return !game.pendingRebuyDecision?.entries.some(
      (entry) => entry.resolution === undefined,
    );
  });
}

/**
 * @param {Game} game
 * @returns {void}
 */
export function clearTableWinner(game) {
  if (game.tournament) {
    delete game.tournament.winner;
  }
}

/**
 * Collapsed tables stay in memory for history/profile links, but they should no
 * longer run hand state or countdown logic after all players are reseated away.
 * @param {Game} game
 */
export function resetClosedTable(game) {
  PokerGame.stopGameTick(game);
  delete game.countdown;
  game.board.cards = [];
  game.hand = PokerGame.createHand();
  delete game.collectingBets;
  delete game.runout;
  delete game.pendingHandHistory;
  delete game.startingNextHand;
  delete game.winnerMessage;
  ActionClock.reset(game.actionClock);
  for (let i = 0; i < game.seats.length; i += 1) {
    game.seats[i] = Seat.empty();
  }
}

/**
 * @param {ManagedTournament} tournament
 * @param {Game} game
 * @param {(game: Game) => void} ensureTableTick
 * @param {import('../shared/duration.js').Ticks} [countdownTicks]
 */
export function syncWaitingTableState(
  tournament,
  game,
  ensureTableTick,
  countdownTicks = HAND_COUNTDOWN_TICKS,
) {
  applyTournamentStateToTable(tournament, game);

  if (!isTableReadyForNextHand(game)) {
    delete game.startingNextHand;
    ensureTableTick(game);
    return;
  }

  if (tournament.breakPhase.kind !== "none" || tournament.pendingRebalance) {
    delete game.startingNextHand;
    delete game.countdown;
  } else if (
    countActivePlayers(game) >= 2 &&
    typeof game.countdown !== "number" &&
    game.startingNextHand !== true
  ) {
    game.countdown = countdownTicks;
  } else if (countActivePlayers(game) < 2) {
    delete game.startingNextHand;
    delete game.countdown;
  }

  ensureTableTick(game);
}

/**
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 * @returns {Array<{ table: import('./mtt.js').ManagedTable, game: Game, activePlayers: number }>}
 */
export function getOpenTables(tournament, games) {
  return tournament.tables
    .map((table) => ({ table, game: games.get(table.tableId) }))
    .filter(
      (entry) => entry.game !== undefined && entry.table.closedAt === undefined,
    )
    .map((entry) => ({
      table: entry.table,
      game: /** @type {Game} */ (entry.game),
      activePlayers: countActivePlayers(/** @type {Game} */ (entry.game)),
    }));
}

/**
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 * @returns {Array<{ table: import('./mtt.js').ManagedTable, game: Game, activePlayers: number }>}
 */
export function getPopulatedOpenTables(tournament, games) {
  return getOpenTables(tournament, games).filter(
    (entry) => entry.activePlayers > 0,
  );
}

/**
 * @param {ManagedTournament} tournament
 * @returns {import('../shared/duration.js').Ticks}
 */
export function getTimeToNextLevel(tournament) {
  return ticksToNextLevel(tournament);
}

/**
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 * @returns {boolean}
 */
export function canStartPendingBreak(tournament, games) {
  if (tournament.breakPhase.kind !== "pending") return false;
  return getPopulatedOpenTables(tournament, games).every((entry) =>
    isHandSettled(entry.game),
  );
}
