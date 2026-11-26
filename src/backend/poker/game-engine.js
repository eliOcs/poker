import * as Betting from "./betting.js";
import * as Actions from "./actions.js";
import * as ActionClock from "./action-clock.js";
import * as HandHistory from "./hand-history/index.js";
import * as TournamentSummary from "./tournament-summary.js";
import { tick, shouldTickBeRunning } from "./game-tick.js";
import { createLog, emitLog } from "../logger.js";
import { TIMER_INTERVAL, TURN_PAUSE_MS } from "./game-constants.js";
import {
  runAll,
  autoFoldSittingOutActingPlayers,
  executePreActions,
} from "./game-runtime-helpers.js";
import {
  clearTable,
  finalizePendingHandHistory,
} from "./game-hand-lifecycle.js";
import {
  processGameFlow,
  finishCollectBets,
  dealRunoutStreet,
  openTurn,
} from "./game-flow.js";

/**
 * @typedef {import('./game-hand-lifecycle.js').FinalizedHand} FinalizedHand
 */

/**
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('./game.js').BroadcastHandler} BroadcastHandler
 */

/**
 * @param {Game} game
 * @returns {{ handNumber: number, phase: string, collectedPot: number, actingSeat: import('./seat-index.js').SeatIndex | undefined, currentBet: number }}
 */
export function gameStateSnapshot(game) {
  return {
    handNumber: game.handNumber,
    phase: game.hand.phase,
    collectedPot: game.hand.collectedPot,
    actingSeat: Betting.actingSeatIndex(game),
    currentBet: game.hand.currentBet,
  };
}

/** @param {Game} game */
export function stopGameTick(game) {
  if (game.tickTimer) {
    clearInterval(game.tickTimer);
    delete game.tickTimer;
  }
  clearTimeout(game.turnTimer);
  delete game.turnTimer;
}

/**
 * @param {Game} game
 * @param {BroadcastHandler} onBroadcast
 */
function ensureTurnOpens(game, onBroadcast) {
  const pendingTurn = Betting.getPendingTurn(game);
  if (!pendingTurn || game.turnTimer) return;
  game.turnTimer = setTimeout(() => {
    delete game.turnTimer;
    if (game.hand.turn === pendingTurn) openPendingTurn(game, onBroadcast);
    else ensureTurnOpens(game, onBroadcast);
  }, TURN_PAUSE_MS);
}

/**
 * @param {Game} game
 * @param {BroadcastHandler} onBroadcast
 */
function openPendingTurn(game, onBroadcast) {
  emitHandEnded(game, onBroadcast, openTurn(game));
  onBroadcast({ type: "gameState", gameId: game.id });
  ensureGameTick(game, onBroadcast);
}

/**
 * @param {Game} game
 * @param {BroadcastHandler} onBroadcast
 * @param {FinalizedHand | undefined} handData
 */
function emitHandEnded(game, onBroadcast, handData) {
  if (handData) {
    onBroadcast({
      type: "handEnded",
      gameId: game.id,
      handNumber: handData.handNumber,
      potResults: handData.potResults,
      historyHand: handData.historyHand,
    });
  }
}

/**
 * Finalizes the previous hand at the next-hand boundary, then lets the MTT
 * coordinator hold the start if a break, rebalance, or rebuy requires it.
 * @param {Game} game
 * @param {BroadcastHandler} onBroadcast
 */
export function startHandAfterCountdown(game, onBroadcast) {
  const coordinatesMttStart =
    game.kind === "mtt" && game.pendingHandHistory !== undefined;
  if (coordinatesMttStart) game.startingNextHand = true;

  const handData = game.pendingHandHistory
    ? finalizePendingHandHistory(game)
    : undefined;
  emitHandEnded(game, onBroadcast, handData);

  if (coordinatesMttStart && game.startingNextHand !== true) return;
  delete game.startingNextHand;
  emitHandEnded(game, onBroadcast, startHand(game));
}

/**
 * Records a timed-out show-or-muck decision as a muck.
 * @param {Game} game
 * @param {number} seatIndex
 */
export function recordAutoMuck(game, seatIndex) {
  const seat = /** @type {import('./seat.js').OccupiedSeat} */ (
    game.seats[seatIndex]
  );
  HandHistory.recordShowdown(game.id, seat.player.id, seat.cards, false);
}

/**
 * @param {Game} game
 * @param {number[]} seatIndexes
 */
function recordAutoMucks(game, seatIndexes) {
  for (const seatIndex of seatIndexes) recordAutoMuck(game, seatIndex);
}

/**
 * Clears the table for the countdown's last second, then starts the hand.
 * @param {Game} game
 * @param {import('./game-tick.js').TickResult} result
 * @param {BroadcastHandler} onBroadcast
 */
function handleCountdown(game, result, onBroadcast) {
  if (result.clearTable) clearTable(game);
  if (result.startHand) startHandAfterCountdown(game, onBroadcast);
}

/**
 * @param {Game} game
 * @param {BroadcastHandler} onBroadcast
 */
export function startGameTick(game, onBroadcast) {
  if (game.tickTimer) {
    return;
  }

  game.tickTimer = setInterval(() => {
    const result = tick(game);

    const timerLog = createLog("timer_action");
    /** @type {Record<string, unknown>} */
    const gameContext = {
      tableId: game.id,
      ...Object.fromEntries(
        Object.entries(result).filter(([, value]) => value !== false),
      ),
    };
    if (game.kind === "mtt") gameContext.tournamentId = game.tournamentId;
    Object.assign(timerLog.context, { game: gameContext });

    recordAutoMucks(game, result.autoMuckSeats ?? []);
    handleCountdown(game, result, onBroadcast);
    if (result.autoActionSeat !== undefined) {
      emitHandEnded(
        game,
        onBroadcast,
        performAutoAction(game, result.autoActionSeat),
      );
    }
    if (result.collectBets) {
      emitHandEnded(game, onBroadcast, finishCollectBets(game));
    }
    if (result.dealNextStreet) {
      emitHandEnded(game, onBroadcast, dealRunoutStreet(game));
      onBroadcast({ type: "gameState", gameId: game.id });
    }

    if (!shouldTickBeRunning(game)) {
      stopGameTick(game);
    }
    ensureTurnOpens(game, onBroadcast);

    let broadcastStats = { recipients: 0, maxPayloadBytes: 0 };
    if (result.shouldBroadcast) {
      broadcastStats = onBroadcast({ type: "gameState", gameId: game.id });
    }

    Object.assign(timerLog.context, {
      game: { ...(timerLog.context.game ?? {}), ...gameStateSnapshot(game) },
      broadcast: broadcastStats,
    });
    emitLog(timerLog);
  }, TIMER_INTERVAL);
}

/**
 * @param {Game} game
 * @param {BroadcastHandler} onBroadcast
 */
export function ensureGameTick(game, onBroadcast) {
  if (shouldTickBeRunning(game) && !game.tickTimer) {
    startGameTick(game, onBroadcast);
  }
  ensureTurnOpens(game, onBroadcast);
}

/**
 * @param {Game} game
 * @param {number} playerCount
 */
function startHandEvent(game, playerCount) {
  game.handLog = createLog("hand");
  Object.assign(game.handLog.context, {
    game: {
      id: game.id,
      handNumber: game.handNumber,
      playerCount,
      isTournament: !!game.tournament?.active,
      ...(game.tournament ? { tournamentLevel: game.tournament.level } : {}),
    },
  });
}

/**
 * @param {Game} game
 */
function recordDealtCards(game) {
  for (const seat of game.seats) {
    if (
      !seat.empty &&
      (!seat.sittingOut || seat.bet > 0) &&
      seat.cards.length > 0
    ) {
      HandHistory.recordDealtCards(game.id, seat.player.id, seat.cards);
    }
  }
}

/**
 * @param {Game} game
 * @returns {FinalizedHand | undefined} the hand, when the blinds alone end it
 */
export function startHand(game) {
  if (!Actions.canDealHand(game)) return;

  if (game.handNumber > 0) {
    Actions.moveButton(game);
  }

  delete game.winnerMessage;
  game.handNumber++;
  Actions.startHand(game);

  if (game.tournament?.active && !game.tournament.startTime) {
    game.tournament.startTime = new Date().toISOString();
  }
  TournamentSummary.startTournament(game);

  const playerCount = game.seats.filter(
    (seat) => !seat.empty && !seat.sittingOut,
  ).length;
  startHandEvent(game, playerCount);

  const sbSeat = Betting.getSmallBlindSeat(game);
  const bbSeat = Betting.getBigBlindSeat(game);
  runAll(Actions.blinds(game));
  HandHistory.startHand(game);

  const sbPlayer = /** @type {import('./seat.js').OccupiedSeat} */ (
    game.seats[sbSeat]
  );
  const bbPlayer = /** @type {import('./seat.js').OccupiedSeat} */ (
    game.seats[bbSeat]
  );
  HandHistory.recordBlind(game.id, sbPlayer.player.id, "sb", sbPlayer.bet);
  HandHistory.recordBlind(game.id, bbPlayer.player.id, "bb", bbPlayer.bet);

  runAll(Actions.dealPreflop(game));
  recordDealtCards(game);

  Betting.startBettingRound(game, "preflop");
  autoFoldSittingOutActingPlayers(game);
  game.hand.currentBet = game.blinds.big;
  ActionClock.reset(game.actionClock);
  executePreActions(game);
  return Betting.actingSeatIndex(game) === undefined
    ? processGameFlow(game)
    : undefined;
}

/**
 * @param {Game} game
 * @param {number} seatIndex
 * @returns {FinalizedHand | undefined}
 */
export function performAutoAction(game, seatIndex) {
  const seat = /** @type {import('./seat.js').Seat} */ (game.seats[seatIndex]);
  if (seat.empty) return;

  const occupiedSeat = /** @type {import('./seat.js').OccupiedSeat} */ (seat);
  if (occupiedSeat.bet === game.hand.currentBet) {
    Actions.check(game, { seat: seatIndex });
    HandHistory.recordAction(game.id, occupiedSeat.player.id, "check");
  } else {
    Actions.fold(game, { seat: seatIndex });
    HandHistory.recordAction(game.id, occupiedSeat.player.id, "fold");
  }

  ActionClock.reset(game.actionClock);
  return processGameFlow(game);
}
