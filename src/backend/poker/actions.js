import * as Seat from "./seat.js";
import * as Deck from "./deck.js";
import * as Betting from "./betting.js";
import {
  findSeatIndex,
  nextSeatIndex,
  seatEntries,
  seatIndex,
} from "./seat-index.js";
import * as TableLog from "./table-log.js";
import { invalidateCallPreActions } from "./pre-action.js";
import { snapToStep } from "../../shared/snap-to-step.js";
import * as ActionClock from "./action-clock.js";
import * as TournamentSummary from "./tournament-summary.js";
import { placeBusts } from "./place-busts.js";
import * as TournamentTick from "./tournament-tick.js";
import { isOnBreak } from "./tournament-clock.js";
import {
  BOT_TABLE_STACK_BIG_BLINDS,
  BOT_TABLE_TOP_UP_BELOW_BIG_BLINDS,
  MUCK_TIMEOUT_TICKS,
  SHOW_CARDS_TICKS,
  HAND_COUNTDOWN_TICKS,
} from "./game-constants.js";

// Re-export dealing functions for backward compatibility
export {
  blinds,
  dealPreflop,
  dealFlop,
  dealTurn,
  dealRiver,
} from "./dealing.js";

/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('./seat.js').Player} Player
 * @typedef {import('./seat.js').Seat} SeatType
 * @typedef {import('./seat.js').OccupiedSeat} OccupiedSeat
 * @typedef {import('./seat-index.js').SeatIndex} SeatIndex
 * @typedef {import('./seat.js').CardSelection} CardSelection
 * @typedef {import('./seat.js').ShownCards} ShownCards
 */

/**
 * Counts players with chips who can play
 * @param {Game} game
 * @returns {number}
 */
export function countPlayersWithChips(game) {
  return game.seats.filter(
    (seat) => !seat.empty && seat.stack > 0 && !Seat.isSittingOut(seat),
  ).length;
}

/**
 * Counts players with chips who are still alive in the game.
 * @param {Game} game
 * @returns {number}
 */
export function countAlivePlayersWithChips(game) {
  return game.seats.filter((seat) => !seat.empty && seat.stack > 0).length;
}

/**
 * Whether the next hand can be dealt. A bot table deals only while every
 * player in a seat plays: the bots never play on without the learner. Its
 * seats are all filled, so the engine always gets the six-handed game it was
 * trained for; only a lesson's scripted hands leave seats empty.
 * @param {Game} game
 * @returns {boolean}
 */
export function canDealHand(game) {
  if (game.kind === "bots") {
    const occupied = game.seats.filter((seat) => !seat.empty).length;
    return countPlayersWithChips(game) === occupied;
  }
  const playersWithChips = game.tournament
    ? countAlivePlayersWithChips(game)
    : countPlayersWithChips(game);
  return playersWithChips >= 2;
}

/**
 * Starts countdown to begin a new hand
 * @param {Game} game
 */
export function start(game) {
  if (game.tournament?.kind === "mtt") {
    throw new Error("table flow is managed by the tournament");
  }
  if (game.hand.phase !== "waiting") {
    throw new Error("hand already in progress");
  }
  if (game.countdown !== undefined) {
    throw new Error("countdown already started");
  }
  if (countPlayersWithChips(game) < 2) {
    throw new Error("need at least 2 players with chips");
  }
  // Cannot start during tournament break
  if (game.tournament && isOnBreak(game.tournament)) {
    throw new Error("cannot start during break");
  }
  game.countdown = HAND_COUNTDOWN_TICKS;
}

/**
 * Resolves the seat index for a sit action
 * @param {Game} game
 * @param {number|undefined} requestedSeat
 * @returns {number}
 */
function resolveSeatForSit(game, requestedSeat) {
  const seat = requestedSeat ?? findSeatIndex(game.seats, (seat) => seat.empty);
  if (seat === undefined) throw new Error("no empty seats");
  if (!Number.isInteger(seat) || seat < 0 || seat >= game.seats.length) {
    throw new Error("invalid seat");
  }
  return seat;
}

/**
 * @param {Game} game
 * @param {string} mttMessage
 */
function assertTableEntryOpen(game, mttMessage) {
  if (game.kind === "bots") {
    throw new Error("bot tables are private");
  }
  if (game.tournament?.kind === "mtt") {
    throw new Error(mttMessage);
  }
  if (
    game.tournament?.kind === "sitngo" &&
    game.tournament.winner !== undefined
  ) {
    throw new Error("tournament is finished");
  }
}

/**
 * Sits a player at a seat
 * @param {Game} game
 * @param {{ seat?: SeatIndex, player: Player }} options
 */
export function sit(game, { seat: requestedSeat, player }) {
  assertTableEntryOpen(game, "table seating is managed by the tournament");
  if (game.tournament && game.tournament.level > 1) {
    throw new Error("registration closed");
  }
  if (game.seats.some((s) => !s.empty && s.player.id === player.id)) {
    throw new Error("already seated at this table");
  }
  const seat = resolveSeatForSit(game, requestedSeat);
  if (!(/** @type {SeatType} */ (game.seats[seat]).empty))
    throw new Error("seat is already occupied");
  // Cash game players start sitting out until they buy in.
  // Tournament players get their stack immediately and are ready to play.
  const seatObj = Seat.occupied(player, 0, true);
  game.seats[seat] = seatObj;
  TableLog.logSeatChange(game, seatIndex(seat), "join");

  if (game.tournament) {
    seatObj.stack = game.tournament.initialStack;
    seatObj.presence = { kind: "playing" };
    seatObj.betting = game.hand.phase === "waiting" ? "open" : "folded";
  }
}

/**
 * Buys in a player for an amount (adds to existing stack)
 * @param {Game} game
 * @param {{ seat: SeatIndex, amount: number }} options
 */
export function buyIn(game, { seat, amount }) {
  // No buy-in allowed in tournaments
  if (game.tournament) {
    throw new Error("buy-in not allowed in tournaments");
  }

  const occupiedSeat = Seat.occupiedAt(game.seats, seat);
  if (occupiedSeat.stack > 0) {
    throw new Error("cannot buy in while holding chips");
  }
  const handInProgress = game.hand.phase !== "waiting";
  if (handInProgress && !Seat.isSittingOut(occupiedSeat)) {
    throw new Error("cannot buy in while playing a hand");
  }
  Seat.addBuyIn(occupiedSeat, game.blinds.big * amount);
  occupiedSeat.presence = { kind: "playing" };
  TableLog.logBuyIn(game, seat, game.blinds.big * amount);
  if (handInProgress) {
    occupiedSeat.betting = "folded";
  }
}

// --- Betting Actions ---

/**
 * @param {Game} game
 * @param {SeatIndex} seat
 * @returns {OccupiedSeat}
 */
function getActingSeat(game, seat) {
  if (seat !== Betting.actingSeatIndex(game)) {
    throw new Error("not your turn");
  }
  return Seat.occupiedAt(game.seats, seat);
}

/**
 * Player checks (passes without betting)
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function check(game, { seat }) {
  const seatObj = getActingSeat(game, seat);
  if (seatObj.bet !== game.hand.currentBet) {
    throw new Error("cannot check - there is a bet to call");
  }

  seatObj.lastAction = "check";
  Betting.advanceAction(game);
}

/**
 * Rejects amounts the table's chips cannot make: between the bounds, a bet or
 * raise must be a multiple of the smallest chip.
 * @param {Game} game
 * @param {Cents} amount
 * @param {Cents} min
 * @param {Cents} max
 */
function assertChipAmount(game, amount, min, max) {
  const step = Betting.getBetStep(game);
  if (snapToStep(amount, { min, max, step }) !== amount) {
    throw new Error(`amount must be a multiple of ${step}`);
  }
}

/**
 * Player places a bet
 * @param {Game} game
 * @param {{ seat: SeatIndex, amount: Cents }} options
 */
export function bet(game, { seat, amount }) {
  const seatObj = getActingSeat(game, seat);
  if (game.hand.currentBet !== 0) {
    throw new Error("cannot bet - there is already a bet");
  }
  if (amount < game.blinds.big) {
    throw new Error("bet must be at least the big blind");
  }
  if (amount > seatObj.stack) {
    throw new Error("bet cannot exceed stack");
  }
  assertChipAmount(game, amount, game.blinds.big, seatObj.stack);

  seatObj.stack -= amount;
  seatObj.bet = amount;
  game.hand.currentBet = amount;
  game.hand.lastRaiseSize = amount;

  if (seatObj.stack === 0) {
    seatObj.betting = "all-in";
    seatObj.lastAction = "all-in";
  } else {
    seatObj.lastAction = "bet";
  }

  invalidateCallPreActions(game);
  Betting.advanceAction(game);
}

/**
 * Player calls the current bet
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function call(game, { seat }) {
  const seatObj = getActingSeat(game, seat);

  const toCall = Betting.getCallAmount(game, seatObj);

  if (toCall === 0) {
    throw new Error("nothing to call");
  }

  seatObj.stack -= toCall;
  seatObj.bet += toCall;

  if (seatObj.stack === 0) {
    seatObj.betting = "all-in";
    seatObj.lastAction = "all-in";
  } else {
    seatObj.lastAction = "call";
  }

  Betting.advanceAction(game);
}

/**
 * @param {Game} game
 * @param {import('./seat.js').OccupiedSeat} seat
 */
function assertMayRaise(game, seat) {
  if (!Betting.mayRaise(game, seat)) {
    throw new Error("cannot raise again before a full raise");
  }
}

/**
 * Player raises the bet
 * @param {Game} game
 * @param {{ seat: SeatIndex, amount: Cents }} options
 */
export function raise(game, { seat, amount }) {
  const seatObj = getActingSeat(game, seat);

  assertMayRaise(game, seatObj);
  const minRaise = Betting.getMinRaise(game);
  if (amount < minRaise) {
    throw new Error(`raise must be at least ${minRaise}`);
  }

  const totalToAdd = amount - seatObj.bet;
  if (totalToAdd > seatObj.stack) {
    throw new Error("raise cannot exceed stack");
  }
  assertChipAmount(game, amount, minRaise, seatObj.bet + seatObj.stack);

  const raiseSize = amount - game.hand.currentBet;

  seatObj.stack -= totalToAdd;
  seatObj.bet = amount;
  game.hand.currentBet = amount;
  game.hand.lastRaiseSize = raiseSize;

  if (seatObj.stack === 0) {
    seatObj.betting = "all-in";
    seatObj.lastAction = "all-in";
  } else {
    seatObj.lastAction = "raise";
  }

  invalidateCallPreActions(game);
  Betting.advanceAction(game);
}

/**
 * @param {Game} game
 * @returns {boolean}
 */
export function offersCardChoice(game) {
  return game.kind !== "bots";
}

/**
 * Player folds their hand
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function fold(game, { seat }) {
  const seatObj = getActingSeat(game, seat);

  seatObj.betting = "folded";
  seatObj.lastAction = "fold";
  if (offersCardChoice(game) && Seat.hasInvestedInPot(seatObj)) {
    seatObj.disclosure = {
      kind: "choosing",
      remainingTicks: MUCK_TIMEOUT_TICKS,
    };
  }

  Betting.advanceAction(game);
}

/**
 * Shows selected hole cards for a seat. A folded player's cards stay hidden
 * while the hand is still being played, so the reveal cannot influence the
 * players left in it: the choice is held, open to change, until the hand ends.
 * @param {Game} game
 * @param {SeatIndex} seat
 * @param {ShownCards} selection which hole cards to show
 * @returns {import('./deck.js').Card[]} cards revealed now; empty when held back
 */
function showHoleCards(game, seat, selection) {
  const seatObj = Seat.occupiedAt(game.seats, seat);
  assertCanShowOrMuck(seatObj, game.hand.phase);
  if (seatObj.disclosure.kind === "choosing") {
    seatObj.disclosure = { kind: "held", show: selection };
    return [];
  }
  return revealHoleCards(seatObj, selection);
}

/**
 * Flips one hole card between shown and mucked in a folded player's held
 * choice. The choice stays open until the hand ends.
 * @param {Game} game
 * @param {{ seat: SeatIndex, card: 0 | 1 }} options
 */
export function toggleShowCard(game, { seat, card }) {
  const seatObj = Seat.occupiedAt(game.seats, seat);
  const { disclosure } = seatObj;
  if (!Seat.canToggleShownCards(disclosure)) {
    throw new Error("can only choose cards to show after folding mid-hand");
  }

  /** @type {CardSelection} */
  const show =
    disclosure.kind === "held" ? [...disclosure.show] : [false, false];
  show[card] = !show[card];
  seatObj.disclosure = { kind: "held", show };
}

/**
 * Settles the choices folded players held while the hand ran: chosen cards
 * are revealed, a hand with none chosen is mucked. A player still deciding
 * through the show-or-muck menu keeps deciding after the hand.
 * @param {Game} game
 * @returns {{ index: SeatIndex, seat: OccupiedSeat, shows: boolean, cards: import('./deck.js').Card[] }[]}
 */
export function resolvePendingShows(game) {
  const results = [];
  for (const [index, seat] of seatEntries(game.seats)) {
    if (seat.empty) continue;
    const { disclosure } = seat;
    if (disclosure.kind === "choosing") {
      seat.disclosure = { ...disclosure, kind: "deciding" };
    } else if (
      disclosure.kind === "held" &&
      Seat.showsAnyCard(disclosure.show)
    ) {
      const cards = revealHoleCards(seat, disclosure.show);
      results.push({ index, seat, shows: true, cards });
    } else if (disclosure.kind === "held") {
      seat.disclosure = { kind: "mucked" };
      results.push({ index, seat, shows: false, cards: seat.cards });
    }
  }
  return results;
}

/**
 * @param {OccupiedSeat} seatObj
 * @param {ShownCards} selection
 * @returns {import('./deck.js').Card[]} the revealed cards
 */
function revealHoleCards(seatObj, selection) {
  seatObj.disclosure = {
    kind: "shown",
    show: selection,
    remainingTicks: SHOW_CARDS_TICKS,
  };
  return seatObj.cards.filter((_, index) => selection[index]);
}

/**
 * @param {OccupiedSeat} seatObj
 * @param {import('./game.js').Phase} phase
 */
function assertCanShowOrMuck(seatObj, phase) {
  const refusal = Seat.whyCannotShowOrMuck(seatObj, phase);
  if (refusal !== undefined) throw new Error(refusal);
}

/**
 * Mucks a folded or uncontested winning hand without revealing either card
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function muck(game, { seat }) {
  const seatObj = Seat.occupiedAt(game.seats, seat);
  assertCanShowOrMuck(seatObj, game.hand.phase);

  seatObj.disclosure =
    seatObj.disclosure.kind === "choosing"
      ? { kind: "held", show: [false, false] }
      : { kind: "mucked" };
}

/**
 * Player shows hole card #1
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 * @returns {import('./deck.js').Card[]}
 */
export function showCard1(game, { seat }) {
  return showHoleCards(game, seat, [true, false]);
}

/**
 * Player shows hole card #2
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 * @returns {import('./deck.js').Card[]}
 */
export function showCard2(game, { seat }) {
  return showHoleCards(game, seat, [false, true]);
}

/**
 * Player shows both hole cards
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 * @returns {import('./deck.js').Card[]}
 */
export function showBothCards(game, { seat }) {
  return showHoleCards(game, seat, [true, true]);
}

/**
 * Player goes all-in
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function allIn(game, { seat }) {
  const seatObj = getActingSeat(game, seat);

  const allInAmount = seatObj.stack;
  const newBet = seatObj.bet + allInAmount;
  if (newBet > game.hand.currentBet) assertMayRaise(game, seatObj);

  seatObj.stack = 0;
  seatObj.bet = newBet;
  seatObj.betting = "all-in";
  seatObj.lastAction = "all-in";

  // Only update the current bet if this is a raise
  if (newBet > game.hand.currentBet) {
    const raiseSize = newBet - game.hand.currentBet;

    // Only counts as a raise if it's at least a min-raise
    // (otherwise it's just a call/incomplete raise)
    if (raiseSize >= game.hand.lastRaiseSize) {
      game.hand.lastRaiseSize = raiseSize;
    }

    game.hand.currentBet = newBet;
    invalidateCallPreActions(game);
  }

  Betting.advanceAction(game);
}

// --- Hand Flow ---

/**
 * @param {Game} game
 * @param {import('./game.js').Phase} phase
 */
function resetHandState(game, phase) {
  game.hand.phase = phase;
  game.hand.collectedPot = 0;
  game.hand.currentBet = 0;
  Betting.setActingSeat(game, undefined);
  game.hand.lastRaiseSize = 0;
}

/**
 * Starts a new hand
 * @param {Game} game
 */
export function startHand(game) {
  const playersWithChips = game.tournament
    ? countAlivePlayersWithChips(game)
    : countPlayersWithChips(game);
  if (playersWithChips < 2) {
    throw new Error("need at least 2 players with chips to start a hand");
  }

  // Reset deck
  game.deck = Deck.create();

  // Reset board
  game.board.cards = [];

  // Reset hand state
  resetHandState(game, "preflop");

  const chargesMissedBlinds = !game.tournament;
  for (const seat of game.seats) {
    if (seat.empty) continue;
    Seat.resetForNewHand(seat);
    const { presence } = seat;
    if (presence.kind === "sitting-out" && chargesMissedBlinds) {
      presence.missedBigBlind = true;
    }
  }
}

/**
 * Ends the current hand
 * @param {Game} game
 */
export function endHand(game) {
  resetHandState(game, "waiting");
  delete game.runout;

  topUpShortBotTableSeats(game);

  for (const seat of game.seats) {
    if (!seat.empty && seat.cards.length > 0) {
      seat.handsPlayed++;
    }
  }

  for (const seat of game.seats) {
    if (!seat.empty && seat.stack === 0) Seat.sitOut(seat);
  }
  if (game.tournament?.kind === "sitngo") {
    const contenders = game.seats.flatMap((seat, index) =>
      seat.empty
        ? []
        : [
            {
              ...seat,
              startingStack: seat.totalInvested,
              seat,
              index: seatIndex(index),
            },
          ],
    );
    for (const { contender, position } of placeBusts(contenders)) {
      contender.seat.bustedPosition = position;
      TournamentSummary.recordElimination(game, contender.seat, position);
      TableLog.logPlace(game, contender.index, position);
    }
  }

  // Convert pending sit-outs into actual sit-outs
  applyPendingSitOuts(game);

  // Start pending break if timer expired during this hand
  TournamentTick.startPendingBreak(game);
}

/**
 * @param {Game} game
 */
export function topUpShortBotTableSeats(game) {
  if (game.kind !== "bots") return;
  const fullStack = BOT_TABLE_STACK_BIG_BLINDS * game.blinds.big;
  const shortStack = BOT_TABLE_TOP_UP_BELOW_BIG_BLINDS * game.blinds.big;
  for (const seat of game.seats) {
    if (seat.empty || seat.stack >= shortStack) continue;
    Seat.addBuyIn(seat, fullStack - seat.stack);
  }
}

/**
 * Moves the dealer button to the next occupied seat
 * @param {Game} game
 */
export function moveButton(game) {
  game.button =
    findSeatIndex(
      game.seats,
      (seat) => !seat.empty && !Seat.isSittingOut(seat),
      nextSeatIndex(game.seats, game.button),
    ) ?? game.button;
}

/**
 * Converts pending sit-outs into actual sit-outs at end of hand
 * @param {Game} game
 */
function applyPendingSitOuts(game) {
  for (const [index, seat] of game.seats.entries()) {
    if (!seat.empty && seat.presence.kind === "sitting-out-after-hand") {
      Seat.sitOut(seat);
      TableLog.logSeatChange(game, seatIndex(index), "sitOut");
    }
  }
}

// --- Sit Out Actions ---

/**
 * Player sits out (takes a break, won't be dealt into hands)
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function sitOut(game, { seat }) {
  if (game.kind === "bots") {
    throw new Error("bot tables have no clock to sit out from");
  }
  const seatObj = Seat.occupiedAt(game.seats, seat);
  if (Seat.isSittingOut(seatObj)) {
    throw new Error("already sitting out");
  }
  if (seatObj.presence.kind === "sitting-out-after-hand") {
    throw new Error("already pending sit out");
  }

  if (game.hand.phase === "waiting" || seatObj.betting === "folded") {
    Seat.sitOut(seatObj);
    TableLog.logSeatChange(game, seat, "sitOut");
  } else {
    seatObj.presence = { kind: "sitting-out-after-hand" };
  }
}

/**
 * Cancels a pending sit-out request
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function cancelSitOut(game, { seat }) {
  const seatObj = Seat.occupiedAt(game.seats, seat);
  if (seatObj.presence.kind !== "sitting-out-after-hand") {
    throw new Error("no pending sit out to cancel");
  }

  seatObj.presence = { kind: "playing" };
}

/**
 * @param {Game} game
 * @param {import('./seat.js').OccupiedSeat} seat
 */
function postMissedBigBlind(game, seat) {
  if (!Seat.owesMissedBigBlind(seat) || game.hand.phase !== "waiting") return;
  const postAmount = Math.min(game.blinds.big, seat.stack);
  seat.stack -= postAmount;
  // The posted blind goes to the pot when the next hand starts
  seat.bet = postAmount;
}

/**
 * Player sits back in (returns from break, posts big blind)
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function sitIn(game, { seat }) {
  if (
    game.tournament?.kind === "sitngo" &&
    game.tournament.winner !== undefined
  ) {
    throw new Error("tournament is finished");
  }
  const seatObj = Seat.occupiedAt(game.seats, seat);
  if (!Seat.isSittingOut(seatObj)) {
    throw new Error("not sitting out");
  }
  const phase = game.hand.phase;
  if (phase !== "waiting" && Seat.isInHand(seatObj)) {
    seatObj.presence = { kind: "playing" };
    TableLog.logSeatChange(game, seat, "sitIn");
    return;
  }
  if (seatObj.stack === 0) {
    throw new Error("need chips to sit in");
  }

  postMissedBigBlind(game, seatObj);
  seatObj.presence = { kind: "playing" };
  TableLog.logSeatChange(game, seat, "sitIn");

  // If sitting in during an active hand, mark as folded so the player
  // isn't included in the current hand's betting rounds (they have no cards).
  // They'll be properly dealt into the next hand after resetForNewHand.
  if (phase !== "waiting") {
    seatObj.betting = "folded";
  }
}

/**
 * Player leaves the table (must be sitting out first)
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function leave(game, { seat }) {
  const refusal = whyNoOneCanLeave(game);
  if (refusal !== undefined) throw new Error(refusal);
  const seatObj = Seat.occupiedAt(game.seats, seat);
  if (!Seat.isSittingOut(seatObj)) {
    throw new Error("must be sitting out to leave");
  }

  TableLog.logSeatChange(game, seat, "leave");
  game.seats[seat] = Seat.empty();
}

/**
 * @param {Game} game
 * @returns {string | undefined} why no player can leave the table now
 */
export function whyNoOneCanLeave(game) {
  if (game.kind === "bots") return "cannot leave a bot table";
  if (game.tournament?.kind === "mtt") {
    return "table seating is managed by the tournament";
  }
  if (game.tournament && game.handNumber > 0) {
    return "cannot leave during a tournament";
  }
  return;
}

// --- Clock Actions ---

/**
 * @param {Game} game
 * @param {{ seat: SeatIndex }} options
 */
export function callClock(game, { seat }) {
  const seatObj = Seat.occupiedAt(game.seats, seat);

  if (!Seat.isActive(seatObj)) {
    throw new Error("must be active in hand to call clock");
  }

  if (Betting.actingSeatIndex(game) === undefined) {
    throw new Error("no one is acting");
  }

  if (seat === Betting.actingSeatIndex(game)) {
    throw new Error("cannot call clock on yourself");
  }

  ActionClock.assertCanStart(game.actionClock);
}
