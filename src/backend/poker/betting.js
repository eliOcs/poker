import * as Seat from "./seat.js";
import { findSeatIndex, nextSeatIndex } from "./seat-index.js";
import { getChipDenomination } from "../../shared/stakes.js";

/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('./game.js').Phase} Phase
 * @typedef {import('./seat-index.js').SeatIndex} SeatIndex
 */

/**
 * Counts players still active in the hand (not folded)
 * @param {Game} game
 * @returns {number}
 */
export function countActivePlayers(game) {
  return game.seats.filter(Seat.isActive).length;
}

/**
 * Counts players who can still act (not folded and not all-in)
 * @param {Game} game
 * @returns {number}
 */
export function countPlayersWhoCanAct(game) {
  return game.seats.filter(Seat.canAct).length;
}

/**
 * Gets the predicate for finding blind seats based on game type
 * In tournaments, sitting out players must still post blinds
 * @param {Game} game
 * @returns {(seat: import('./seat.js').Seat) => boolean}
 */
function getBlindPredicate(game) {
  return game.tournament?.active ? Seat.canPostBlinds : Seat.isActive;
}

/**
 * Counts players eligible to post blinds based on game type.
 * In tournaments this includes sitting out players with chips.
 * @param {Game} game
 * @returns {number}
 */
function countBlindEligiblePlayers(game) {
  const predicate = getBlindPredicate(game);
  return game.seats.filter(predicate).length;
}

/**
 * @param {SeatIndex | undefined} seat
 * @param {string} blind
 * @returns {SeatIndex}
 */
function requireBlindSeat(seat, blind) {
  if (seat === undefined) throw new Error(`no seat can post the ${blind}`);
  return seat;
}

/**
 * Gets the index of the small blind seat
 * @param {Game} game
 * @returns {SeatIndex}
 */
export function getSmallBlindSeat(game) {
  const blindEligiblePlayers = countBlindEligiblePlayers(game);
  const predicate = getBlindPredicate(game);

  // Heads-up: button is small blind.
  const start =
    blindEligiblePlayers === 2
      ? game.button
      : nextSeatIndex(game.seats, game.button);
  return requireBlindSeat(
    findSeatIndex(game.seats, predicate, start),
    "small blind",
  );
}

/**
 * Gets the index of the big blind seat
 * @param {Game} game
 * @returns {SeatIndex}
 */
export function getBigBlindSeat(game) {
  const smallBlind = getSmallBlindSeat(game);
  const blindEligiblePlayers = countBlindEligiblePlayers(game);
  const predicate =
    blindEligiblePlayers === 2 && !game.tournament?.active
      ? Seat.isActive
      : getBlindPredicate(game);
  return requireBlindSeat(
    findSeatIndex(game.seats, predicate, nextSeatIndex(game.seats, smallBlind)),
    "big blind",
  );
}

/**
 * Gets the first player to act in a betting round
 * @param {Game} game
 * @param {Phase} phase - 'preflop', 'flop', 'turn', or 'river'
 * @returns {SeatIndex | undefined} undefined if no one can act
 */
export function getFirstToAct(game, phase) {
  const lastBeforeFirst =
    phase === "preflop" ? getBigBlindSeat(game) : game.button;
  return findSeatIndex(
    game.seats,
    Seat.canAct,
    nextSeatIndex(game.seats, lastBeforeFirst),
  );
}

/**
 * Gets the next player to act after current
 * @param {Game} game
 * @returns {SeatIndex | undefined} undefined if no one else can act
 */
export function getNextToAct(game) {
  const acting = actingSeatIndex(game);
  if (acting === undefined) return undefined;

  const next = findSeatIndex(
    game.seats,
    Seat.canAct,
    nextSeatIndex(game.seats, acting),
  );
  return next === acting ? undefined : next;
}

/**
 * Gets the minimum bet amount
 * @param {Game} game
 * @returns {Cents}
 */
export function getMinBet(game) {
  return game.blinds.big;
}

/**
 * Gets the table's smallest chip. Bets and raises move in multiples of it,
 * except the minimum and an all-in.
 * @param {Game} game
 * @returns {Cents}
 */
export function getBetStep(game) {
  return getChipDenomination(game.blinds.small, game.blinds.big);
}

/**
 * Gets the minimum raise amount (total bet, not raise increment)
 * @param {Game} game
 * @returns {Cents}
 */
export function getMinRaise(game) {
  const raiseSize = Math.max(game.hand.lastRaiseSize, game.blinds.big);
  return game.hand.currentBet + raiseSize;
}

/**
 * @param {Game} game
 * @param {SeatIndex | undefined} seatIndex - undefined when nobody is to act
 */
export function setActingSeat(game, seatIndex) {
  if (seatIndex === undefined) delete game.hand.turn;
  else game.hand.turn = { seat: seatIndex, open: false };
}

/**
 * @param {Game} game
 * @returns {SeatIndex | undefined} undefined if nobody is to act
 */
export function actingSeatIndex(game) {
  return game.hand.turn?.seat;
}

/** @param {Game} game */
export function openActingTurn(game) {
  if (!game.hand.turn) throw new Error("no turn to open");
  game.hand.turn.open = true;
}

/**
 * @param {Game} game
 * @returns {import('./game.js').Turn | undefined}
 */
export function getPendingTurn(game) {
  const turn = game.hand.turn;
  return turn && !turn.open ? turn : undefined;
}

/**
 * @param {Game} game
 * @returns {boolean}
 */
export function isTurnPending(game) {
  return getPendingTurn(game) !== undefined;
}

/**
 * @param {Game} game
 * @param {number} seatIndex
 * @returns {boolean}
 */
export function hasOpenTurn(game, seatIndex) {
  return game.hand.turn?.seat === seatIndex && game.hand.turn.open;
}

/** @type {ReadonlySet<import('./game.js').Phase>} */
const BETTING_PHASES = new Set(["preflop", "flop", "turn", "river"]);

/**
 * @param {import('./game.js').Phase} phase
 * @returns {boolean}
 */
export function isBettingPhase(phase) {
  return BETTING_PHASES.has(phase);
}

/**
 * Gets the amount needed to call for a specific seat
 * @param {Game} game
 * @param {number} seatIndex
 * @returns {Cents}
 */
export function getCallAmount(game, seatIndex) {
  const seat = /** @type {import('./seat.js').Seat} */ (game.seats[seatIndex]);
  if (seat.empty) return 0;
  const occupiedSeat = /** @type {import('./seat.js').OccupiedSeat} */ (seat);
  return Math.min(game.hand.currentBet - occupiedSeat.bet, occupiedSeat.stack);
}

/**
 * Initializes the betting round state
 * @param {Game} game
 * @param {Phase} phase
 */
export function startBettingRound(game, phase) {
  game.hand.phase = phase;

  const firstActor = getFirstToAct(game, phase);

  // Reset bets and lastAction for postflop rounds
  if (phase !== "preflop") {
    for (const seat of game.seats) {
      if (!seat.empty) {
        seat.bet = 0;
        delete seat.lastAction;
      }
    }
    game.hand.currentBet = 0;
    game.hand.lastRaiseSize = 0;
  } else {
    // Preflop: currentBet is the big blind (already posted)
    game.hand.currentBet = game.blinds.big;
    game.hand.lastRaiseSize = game.blinds.big;
  }

  // With at most one player able to act, nobody can respond to a bet, so the
  // round is over unless that player still has a blind to call.
  if (countPlayersWhoCanAct(game) <= 1 && !hasBetToCall(game, firstActor)) {
    setActingSeat(game, undefined);
    return;
  }

  setActingSeat(game, firstActor);
}

/**
 * Whether a seat has put in less than someone else this round.
 * @param {Game} game
 * @param {SeatIndex | undefined} seatIndex
 * @returns {boolean}
 */
function hasBetToCall(game, seatIndex) {
  if (seatIndex === undefined) return false;
  const { bet } = /** @type {import('./seat.js').OccupiedSeat} */ (
    game.seats[seatIndex]
  );
  return game.seats.some((other) => !other.empty && other.bet > bet);
}

/**
 * Collects all bets into the pot and resets for next round
 * @param {Game} game
 */
export function collectBets(game) {
  for (const seat of game.seats) {
    if (!seat.empty) {
      game.hand.collectedPot += seat.bet;
      seat.totalInvested += seat.bet;
      seat.bet = 0;
    }
  }
  game.hand.currentBet = 0;
  game.hand.lastRaiseSize = 0;
}

/**
 * Advances to the next player after an action
 * @param {Game} game
 */
export function advanceAction(game) {
  // Check for immediate termination conditions
  if (countActivePlayers(game) <= 1) {
    setActingSeat(game, undefined);
    return;
  }

  // If no one can act anymore (all all-in or folded)
  if (countPlayersWhoCanAct(game) === 0) {
    setActingSeat(game, undefined);
    return;
  }

  // The round is over once everyone who can still act has acted in it and
  // matched the bet. Coming back round to the last raiser is not enough: an
  // all-in smaller than a full raise leaves the raiser chips to call.
  if (
    game.seats.every(
      (seat) =>
        !Seat.canAct(seat) ||
        (seat.lastAction !== undefined && seat.bet === game.hand.currentBet),
    )
  ) {
    setActingSeat(game, undefined);
    return;
  }

  setActingSeat(game, getNextToAct(game));
}
