import * as Seat from "./seat.js";
import { nextIndex, findIndex } from "./circular-array.js";
import { getChipDenomination } from "../../shared/stakes.js";

/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('./game.js').Phase} Phase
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
 * Gets the index of the small blind seat
 * @param {Game} game
 * @returns {number}
 */
export function getSmallBlindSeat(game) {
  const blindEligiblePlayers = countBlindEligiblePlayers(game);
  const predicate = getBlindPredicate(game);

  // Heads-up: button is small blind.
  if (blindEligiblePlayers === 2) {
    return findIndex(game.seats, predicate, game.button);
  }

  // Normal: first eligible player after button (includes sitting out in tournaments)
  return findIndex(game.seats, predicate, nextIndex(game.seats, game.button));
}

/**
 * Gets the index of the big blind seat
 * @param {Game} game
 * @returns {number}
 */
export function getBigBlindSeat(game) {
  const smallBlind = getSmallBlindSeat(game);
  const blindEligiblePlayers = countBlindEligiblePlayers(game);
  const predicate =
    blindEligiblePlayers === 2 && !game.tournament?.active
      ? Seat.isActive
      : getBlindPredicate(game);
  return findIndex(game.seats, predicate, nextIndex(game.seats, smallBlind));
}

/**
 * Gets the first player to act in a betting round
 * @param {Game} game
 * @param {Phase} phase - 'preflop', 'flop', 'turn', or 'river'
 * @returns {number} - Seat index
 */
export function getFirstToAct(game, phase) {
  if (phase === "preflop") {
    // Preflop: first player after big blind
    const bigBlind = getBigBlindSeat(game);
    return findIndex(game.seats, Seat.canAct, nextIndex(game.seats, bigBlind));
  }

  // Postflop: first active player after button
  return findIndex(game.seats, Seat.canAct, nextIndex(game.seats, game.button));
}

/**
 * Gets the next player to act after current
 * @param {Game} game
 * @returns {number} - Seat index, or -1 if no one can act
 */
export function getNextToAct(game) {
  if (actingSeatIndex(game) === -1) {
    return -1;
  }

  const next = findIndex(
    game.seats,
    Seat.canAct,
    nextIndex(game.seats, actingSeatIndex(game)),
  );

  // If we've come back to the same seat, no one else can act
  if (next === actingSeatIndex(game)) {
    return -1;
  }

  return next;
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
 * @param {number} seatIndex
 */
export function setActingSeat(game, seatIndex) {
  if (seatIndex === -1) delete game.hand.turn;
  else game.hand.turn = { seat: seatIndex, open: false };
}

/**
 * @param {Game} game
 * @returns {number} the acting seat, or -1 if nobody is to act
 */
export function actingSeatIndex(game) {
  return game.hand.turn?.seat ?? -1;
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
    setActingSeat(game, -1);
    game.hand.lastRaiser = -1;
    return;
  }

  setActingSeat(game, firstActor);

  // Set lastRaiser to first actor so round ends when action returns to them.
  // For preflop, this gives BB their "option" to check or raise.
  // For postflop, this ends the round after everyone checks.
  game.hand.lastRaiser = firstActor;
}

/**
 * Whether a seat has put in less than someone else this round.
 * @param {Game} game
 * @param {number} seatIndex - Seat index, or -1 for none
 * @returns {boolean}
 */
function hasBetToCall(game, seatIndex) {
  if (seatIndex === -1) return false;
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
  game.hand.lastRaiser = -1;
  game.hand.lastRaiseSize = 0;
}

/**
 * Advances to the next player after an action
 * @param {Game} game
 */
export function advanceAction(game) {
  // Check for immediate termination conditions
  if (countActivePlayers(game) <= 1) {
    setActingSeat(game, -1);
    return;
  }

  // If no one can act anymore (all all-in or folded)
  if (countPlayersWhoCanAct(game) === 0) {
    setActingSeat(game, -1);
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
    setActingSeat(game, -1);
    return;
  }

  // Find next player to act
  const next = getNextToAct(game);

  // If lastRaiser can't act (folded or all-in), update it to the next player.
  // This ensures the round will end when action returns to them.
  // We do this AFTER the cycle check to avoid immediately ending the round.
  const lastRaiserSeat = /** @type {import('./seat.js').Seat} */ (
    game.seats[game.hand.lastRaiser]
  );
  if (game.hand.lastRaiser !== -1 && !Seat.canAct(lastRaiserSeat)) {
    game.hand.lastRaiser = next;
  }

  setActingSeat(game, next);
}
