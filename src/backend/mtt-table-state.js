import * as PokerGame from "./poker/game.js";
import * as ActionClock from "./poker/action-clock.js";
import * as Seat from "./poker/seat.js";
import * as Tournament from "../shared/tournament.js";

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

  const blinds = tournament.blindLevels.find(
    ({ level }) => level === tournament.level,
  );
  if (!blinds) {
    throw new Error(
      `Tournament blind schedule has no level ${tournament.level}`,
    );
  }
  game.blinds = {
    ante: blinds.ante,
    small: blinds.small,
    big: blinds.big,
  };
  game.tournament.level = tournament.level;
  game.tournament.levelTicks = tournament.levelTicks;
  game.tournament.onBreak = tournament.onBreak;
  game.tournament.pendingBreak = tournament.pendingBreak;
  game.tournament.breakTicks = tournament.breakTicks;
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
    game.runout?.active !== true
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
      entrant.status === "registered" ||
      entrant.status === "seated" ||
      entrant.status === "winner"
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
  if (tournament.status !== "running") return false;

  return tournament.tables.every((table) => {
    const game = games.get(table.tableId);
    if (!game) throw new Error("managed tournament table not found");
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

const NEXT_HAND_COUNTDOWN_SECONDS = 5;

/**
 * @param {ManagedTournament} tournament
 * @param {Game} game
 * @param {(game: Game) => void} ensureTableTick
 * @param {number} [countdownSeconds]
 */
export function syncWaitingTableState(
  tournament,
  game,
  ensureTableTick,
  countdownSeconds = NEXT_HAND_COUNTDOWN_SECONDS,
) {
  applyTournamentStateToTable(tournament, game);

  if (!isTableReadyForNextHand(game)) {
    delete game.startingNextHand;
    ensureTableTick(game);
    return;
  }

  if (
    tournament.onBreak ||
    tournament.pendingBreak ||
    tournament.pendingRebalance
  ) {
    delete game.startingNextHand;
    delete game.countdown;
  } else if (
    countActivePlayers(game) >= 2 &&
    typeof game.countdown !== "number" &&
    game.startingNextHand !== true
  ) {
    game.countdown = countdownSeconds;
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
 * @returns {number}
 */
export function getTimeToNextLevel(tournament) {
  if (tournament.onBreak) {
    return tournament.breakDurationTicks - tournament.breakTicks;
  }
  return tournament.levelDurationTicks - tournament.levelTicks;
}

/**
 * @param {ManagedTournament} tournament
 * @param {Map<string, Game>} games
 * @returns {boolean}
 */
export function canStartPendingBreak(tournament, games) {
  if (!tournament.pendingBreak) return false;
  return getPopulatedOpenTables(tournament, games).every((entry) =>
    isHandSettled(entry.game),
  );
}
