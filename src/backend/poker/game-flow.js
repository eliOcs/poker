import * as Betting from "./betting.js";
import * as Showdown from "./showdown.js";
import * as Actions from "./actions.js";
import * as ActionClock from "./action-clock.js";
import * as Seat from "./seat.js";
import * as HandHistory from "./hand-history/index.js";
import HandRankings from "./hand-rankings.js";
import { RUNOUT_DELAY_TICKS } from "./game-constants.js";
import {
  actForSittingOutPlayers,
  executePreActions,
  runAll,
} from "./game-runtime-helpers.js";
import { autoStartNextHand } from "./game-hand-lifecycle.js";
import { emitLog } from "../logger.js";

/**
 * @typedef {import('./deck.js').Card} Card
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('./game.js').Phase} Phase
 * @typedef {import('./game-hand-lifecycle.js').FinalizedHand} FinalizedHand
 */

/**
 * @param {Game} game
 * @param {import('./showdown.js').PotResult[]} potResults
 * @returns {{ winnerSeat: import('./seat.js').OccupiedSeat, seatIndex: number, amount: number, handRank: string, isSplit: boolean }}
 */
function getWinnerInfo(game, potResults) {
  const mainPot = /** @type {import('./showdown.js').PotResult} */ (
    potResults[0]
  );
  const isSplit = mainPot.winners.length > 1;
  const seatIndex = /** @type {number} */ (mainPot.winners[0]);
  const winnerSeat = /** @type {import('./seat.js').OccupiedSeat} */ (
    game.seats[seatIndex]
  );
  const amount = mainPot.awards.reduce((sum, award) => sum + award.amount, 0);
  const handRank = HandRankings.formatHand(
    /** @type {import('./hand-rankings.js').EvaluatedHand} */ (
      mainPot.winningHand
    ),
  );
  return { winnerSeat, seatIndex, amount, handRank, isSplit };
}

/**
 * @param {Game} game
 * @param {string} winnerName
 * @param {string} wonBy
 * @param {number} amount
 */
function logHandEnded(game, winnerName, wonBy, amount) {
  if (!game.handLog) return;

  Object.assign(game.handLog.context, {
    winner: { name: winnerName, wonBy, amount },
  });
  emitLog(game.handLog);
  delete game.handLog;
}

/**
 * @param {Game} game
 * @returns {FinalizedHand | undefined}
 */
function handleFoldWin(game) {
  const result = Showdown.awardToLastPlayer(game);
  const winnerSeat = /** @type {import('./seat.js').OccupiedSeat} */ (
    game.seats[result.winner]
  );
  const winnerName = winnerSeat.player.name ?? `Seat ${result.winner + 1}`;

  game.winnerMessage = {
    playerName: winnerName,
    amount: result.amount,
    isSplit: false,
  };

  game.pendingHandHistory = [
    {
      potAmount: result.amount,
      winners: [result.winner],
      winningHand: undefined,
      winningCards: undefined,
      awards: [{ seat: result.winner, amount: result.amount }],
    },
  ];

  logHandEnded(game, winnerName, "fold", result.amount);

  finishHand(game);
  if (!Actions.offersCardChoice(game)) {
    showWinnerCards(game, winnerSeat);
  }
  return autoStartNextHand(game);
}

/**
 * @param {Game} game
 * @param {import('./seat.js').OccupiedSeat} winnerSeat
 */
function showWinnerCards(game, winnerSeat) {
  const seat = game.seats.indexOf(winnerSeat);
  const cards = Actions.showBothCards(game, { seat });
  HandHistory.recordShowdown(game.id, winnerSeat.player.id, cards, true);
}

/**
 * Ends the hand, then settles and records the show-or-muck choices folded
 * players held while it was running.
 * @param {Game} game
 */
function finishHand(game) {
  Actions.endHand(game);
  for (const { seat, shows, cards } of Actions.resolvePendingShows(game)) {
    HandHistory.recordShowdown(game.id, seat.player.id, cards, shows);
  }
}

/**
 * @param {Game} game
 */
function recordShowdownCards(game) {
  for (const seat of game.seats) {
    if (Seat.isInHand(seat) && seat.cards.length > 0) {
      HandHistory.recordShowdown(game.id, seat.player.id, seat.cards, true);
    }
  }
}

/**
 * @param {Game} game
 * @returns {FinalizedHand | undefined}
 */
function handleShowdown(game) {
  const gen = Showdown.showdown(game);
  let result = gen.next();
  while (!result.done) {
    result = gen.next();
  }
  const potResults = result.value;

  HandHistory.recordStreet(game.id, "showdown");
  recordShowdownCards(game);

  const winnerInfo = getWinnerInfo(game, potResults);
  const winnerName =
    winnerInfo.winnerSeat.player.name ?? `Seat ${winnerInfo.seatIndex + 1}`;
  game.winnerMessage = {
    ...(winnerInfo.isSplit
      ? { isSplit: true }
      : { isSplit: false, playerName: winnerName }),
    handRank: winnerInfo.handRank,
    amount: winnerInfo.amount,
  };
  logHandEnded(game, winnerName, winnerInfo.handRank, winnerInfo.amount);

  game.pendingHandHistory = potResults;
  finishHand(game);
  return autoStartNextHand(game);
}

/** @type {Record<"preflop" | "flop" | "turn", { next: "flop" | "turn" | "river", deal: (game: Game) => Generator, getCards: (game: Game) => Card[] }>} */
const STREET_HANDLERS = {
  preflop: {
    next: "flop",
    deal: Actions.dealFlop,
    getCards: (game) => game.board.cards,
  },
  flop: {
    next: "turn",
    deal: Actions.dealTurn,
    getCards: (game) => [/** @type {Card} */ (game.board.cards[3])],
  },
  turn: {
    next: "river",
    deal: Actions.dealRiver,
    getCards: (game) => [/** @type {Card} */ (game.board.cards[4])],
  },
};

/**
 * @param {Game["hand"]["phase"]} phase
 */
function getStreetHandler(phase) {
  // Bets are collected and runouts dealt only on a street before the river.
  return STREET_HANDLERS[/** @type {"preflop" | "flop" | "turn"} */ (phase)];
}

/**
 * @param {Game} game
 * @returns {FinalizedHand | undefined}
 */
export function openTurn(game) {
  Betting.openActingTurn(game);
  return processGameFlow(game);
}

/**
 * @param {Game} game
 * @returns {FinalizedHand | undefined}
 */
export function processGameFlow(game) {
  if (actForSittingOutPlayers(game)) {
    ActionClock.reset(game.actionClock);
  }
  executePreActions(game);

  if (Betting.countPlayersInHand(game) <= 1) {
    return handleFoldWin(game);
  }

  if (Betting.actingSeatIndex(game) !== undefined) {
    return;
  }

  game.collectingBets = { active: false, delayTicks: 1 };
  return;
}

/**
 * @param {Game} game
 * @returns {FinalizedHand | undefined}
 */
export function finishCollectBets(game) {
  const phase = game.hand.phase;
  delete game.collectingBets;

  Betting.collectBets(game);

  if (phase === "river") {
    return handleShowdown(game);
  }

  if (Betting.countPlayersWhoCanAct(game) <= 1) {
    game.runout = { active: true, delayTicks: RUNOUT_DELAY_TICKS };
    return;
  }

  const handler = getStreetHandler(phase);
  runAll(handler.deal(game));
  HandHistory.recordStreet(game.id, handler.next, handler.getCards(game));
  Betting.startBettingRound(game, handler.next);
  return processGameFlow(game);
}

/**
 * @param {Game} game
 * @returns {FinalizedHand | undefined}
 */
export function dealRunoutStreet(game) {
  const phase = game.hand.phase;
  if (phase === "river") {
    return handleShowdown(game);
  }

  const handler = getStreetHandler(phase);
  runAll(handler.deal(game));
  HandHistory.recordStreet(game.id, handler.next, handler.getCards(game));
  game.hand.phase = handler.next;

  game.runout = { active: true, delayTicks: RUNOUT_DELAY_TICKS };
  return;
}
