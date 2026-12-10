import * as Betting from "./betting.js";
import { seatEntries } from "./seat-index.js";
import * as Seat from "./seat.js";
/**
 * Game tick module - handles all time-based game logic
 * Designed to be called every second by the server's tick timer
 *
 * All timing is based on tick counts, not wall-clock time.
 * This makes timing deterministic and testable, and allows
 * TIMER_SPEED to affect all time-based actions uniformly.
 */

import * as ActionClock from "./action-clock.js";
import * as TournamentTick from "./tournament-tick.js";
import { isOnBreak } from "./tournament-clock.js";

/**
 * @typedef {import('./game.js').Game} Game
 */

/**
 * @typedef {Object} TickResult
 * @property {boolean} shouldBroadcast - Whether to broadcast state to clients
 * @property {boolean} clearTable - Whether to take the finished hand off the table
 * @property {boolean} startHand - Whether to start a new hand
 * @property {import("./seat-index.js").SeatIndex} [autoActionSeat] - Seat index to auto-action (check/fold)
 * @property {'clock'} [autoActionReason] - Why auto-action triggered
 * @property {import("./seat-index.js").SeatIndex[]} [autoMuckSeats] - Seats whose show-or-muck decision expired
 * @property {boolean} tournamentLevelChanged - Whether tournament blind level changed
 * @property {boolean} tournamentBreakStarted - Whether tournament break started
 * @property {boolean} tournamentBreakEnded - Whether tournament break ended
 * @property {boolean} tournamentEnded - Whether tournament has a winner
 * @property {boolean} dealNextStreet - Whether to deal next street in runout
 * @property {boolean} collectBets - Whether to finish bet collection
 */

/**
 * Handles countdown tick logic
 * @param {Game} game
 * @param {TickResult} result
 */
function handleCountdown(game, result) {
  if (typeof game.countdown !== "number") return;

  game.countdown -= 1;
  result.shouldBroadcast = true;

  // The last second shows an empty table, so the next deal starts afresh.
  if (game.countdown === 1) result.clearTable = true;
  if (game.countdown <= 0) {
    delete game.countdown;
    result.startHand = true;
  }
}

/**
 * Handles clock expiry auto-action check
 * @param {Game} game
 * @param {import('./seat-index.js').SeatIndex} actingSeat
 * @param {TickResult} result
 */
function handleClockExpiry(game, actingSeat, result) {
  if (
    result.autoActionSeat === undefined &&
    ActionClock.tick(game.actionClock)
  ) {
    result.autoActionSeat = actingSeat;
    result.autoActionReason = "clock";
  }
}

/**
 * Creates empty tick result
 * @returns {TickResult}
 */
function createTickResult() {
  return {
    shouldBroadcast: false,
    clearTable: false,
    startHand: false,
    tournamentLevelChanged: false,
    tournamentBreakStarted: false,
    tournamentBreakEnded: false,
    tournamentEnded: false,
    dealNextStreet: false,
    collectBets: false,
  };
}

/**
 * Handles tournament tick and returns true if on break
 * @param {Game} game
 * @param {TickResult} result
 * @returns {boolean} Whether tournament is on break
 */
function handleTournamentTick(game, result) {
  if (!game.tournament) return false;

  const tournamentResult = TournamentTick.tick(game);
  result.tournamentLevelChanged = tournamentResult.levelChanged;
  result.tournamentBreakStarted = tournamentResult.breakStarted;
  result.tournamentBreakEnded = tournamentResult.breakEnded;
  result.tournamentEnded = tournamentResult.tournamentEnded;

  const hasChange =
    tournamentResult.levelChanged ||
    tournamentResult.breakStarted ||
    tournamentResult.breakEnded ||
    tournamentResult.tournamentEnded;

  if (hasChange) {
    result.shouldBroadcast = true;
  }

  if (isOnBreak(game.tournament)) {
    result.shouldBroadcast = true;
    return true;
  }

  return false;
}

/**
 * Handles acting player tick
 * @param {Game} game
 * @param {TickResult} result
 * @returns {boolean} Whether there's an acting player
 */
function handleActingTick(game, result) {
  const actingSeat = Betting.actingSeatIndex(game);
  if (actingSeat === undefined) return false;

  ActionClock.tickWait(game.actionClock);
  handleClockExpiry(game, actingSeat, result);
  result.shouldBroadcast = true;
  return true;
}

/**
 * Handles bet collection tick (animation delay before clearing bets)
 * @param {Game} game
 * @param {TickResult} result
 */
function handleCollectBetsTick(game, result) {
  if (!game.collectingBets) return;

  if (!game.collectingBets.active) {
    // First tick: activate flag so clients see it (bets still on seats)
    game.collectingBets.active = true;
    result.shouldBroadcast = true;
    return;
  }

  game.collectingBets.delayTicks -= 1;
  result.shouldBroadcast = true;

  if (game.collectingBets.delayTicks <= 0) {
    result.collectBets = true;
  }
}

/**
 * Handles runout tick (all-in scenario street dealing)
 * @param {Game} game
 * @param {TickResult} result
 */
function handleRunoutTick(game, result) {
  if (!game.runout?.active) return;

  game.runout.delayTicks -= 1;
  result.shouldBroadcast = true;

  if (game.runout.delayTicks <= 0) {
    result.dealNextStreet = true;
  }
}

/**
 * Handles show-or-muck decision windows
 * @param {Game} game
 * @param {TickResult} result
 */
function handleMuckDecisions(game, result) {
  for (const [seatIndex, seat] of seatEntries(game.seats)) {
    if (seat.empty) continue;
    const { disclosure } = seat;
    if (!Seat.isOpenCardChoice(disclosure)) continue;

    disclosure.remainingTicks -= 1;
    result.shouldBroadcast = true;
    if (disclosure.remainingTicks > 0) continue;
    if (disclosure.kind === "choosing") {
      // A held choice stays open until the hand ends; only the menu closes.
      seat.disclosure = { kind: "held", show: [false, false] };
    } else {
      seat.disclosure = { kind: "mucked" };
      (result.autoMuckSeats ??= []).push(seatIndex);
    }
  }
}

/**
 * Hides voluntarily shown cards after their display window expires.
 * @param {Game} game
 * @param {TickResult} result
 */
function handleShownCards(game, result) {
  for (const seat of game.seats) {
    if (seat.empty) continue;
    const { disclosure } = seat;
    if (disclosure.kind !== "shown" || disclosure.remainingTicks === 0) {
      continue;
    }
    disclosure.remainingTicks -= 1;
    if (disclosure.remainingTicks === 0) {
      result.shouldBroadcast = true;
    }
  }
}

/**
 * Processes one game tick (called every second, or faster with TIMER_SPEED)
 * @param {Game} game
 * @returns {TickResult}
 */
export function tick(game) {
  const result = createTickResult();

  handleMuckDecisions(game, result);
  handleShownCards(game, result);
  if (handleTournamentTick(game, result)) {
    return result;
  }

  handleCountdown(game, result);
  handleCollectBetsTick(game, result);
  handleActingTick(game, result);
  handleRunoutTick(game, result);

  return result;
}

/**
 * Checks if the game tick timer should be running
 * @param {Game} game
 * @returns {boolean}
 */
export function shouldTickBeRunning(game) {
  const hasCountdown = typeof game.countdown === "number";
  const hasActingPlayer = Betting.actingSeatIndex(game) !== undefined;
  const isTournamentTicking = TournamentTick.shouldTournamentTick(game);
  const isRunningOut = game.runout?.active === true;
  const isCollectingBets = Boolean(game.collectingBets);
  const hasCardDecisionTimer = game.seats.some(
    (seat) =>
      !seat.empty &&
      (Seat.isOpenCardChoice(seat.disclosure) || Seat.isShowingCards(seat)),
  );
  return (
    hasCountdown ||
    hasActingPlayer ||
    isTournamentTicking ||
    isRunningOut ||
    isCollectingBets ||
    hasCardDecisionTimer
  );
}
