/**
 * @typedef {import('./types.js').Cents} Cents
 * @typedef {import('../../shared/duration.js').Ticks} Ticks
 * @typedef {import('./deck.js').Card} Card
 * @typedef {import('../id.js').Id} Id
 */

/**
 * @typedef {object} Player
 * @property {Id} id - Player unique identifier
 * @property {string|undefined} name - Player display name
 * @property {string} [avatarRevision] - Hash of the public avatar configuration
 * @property {true} [bot] - Decisions come from the bot engine, not a person
 */

/**
 * @typedef {'check' | 'call' | 'bet' | 'raise' | 'fold' | 'all-in'} LastAction
 */

/**
 * @typedef {"open" | "folded" | "all-in"} Betting
 * @typedef {{ kind: "playing" }
 *   | { kind: "sitting-out-after-hand" }
 *   | { kind: "sitting-out", missedBigBlind: boolean }} Presence
 */

/**
 * @typedef {[boolean, boolean]} CardSelection
 * @typedef {[true, false] | [false, true] | [true, true]} ShownCards
 */

/**
 * @typedef {{ kind: "hidden" }
 *   | { kind: "revealed" }
 *   | { kind: "choosing", remainingTicks: Ticks }
 *   | { kind: "held", show: CardSelection }
 *   | { kind: "deciding", remainingTicks: Ticks }
 *   | { kind: "shown", show: ShownCards, remainingTicks: Ticks }
 *   | { kind: "mucked" }} Disclosure
 * @typedef {Extract<Disclosure, { kind: "choosing" | "deciding" }>} OpenCardChoice
 */

/**
 * @typedef {object} EmptySeat
 * @property {true} empty
 */

/**
 * @typedef {object} OccupiedSeat
 * @property {false} empty
 * @property {Player} player - Player object with id
 * @property {Cents} stack - Chips behind (not in pot)
 * @property {Cents} bet - Current bet in this betting round
 * @property {Cents} totalInvested - Total chips put in pot this hand (for side pots)
 * @property {Cents} totalBuyIn - Chips brought to a cash or bot table this session, net of what a bot table's reset takes off (for ranking); tournaments rank by entries instead
 * @property {number} handsPlayed - Number of hands played this session (for ranking)
 * @property {Card[]} cards - Hole cards
 * @property {Betting} betting - Whether the player can still bet this hand, folded or is all-in
 * @property {Presence} presence
 * @property {boolean} disconnected - Whether player's WebSocket is disconnected
 * @property {LastAction} [lastAction] - Last action taken this betting round
 * @property {Cents} [handResult] - Result of the hand (positive for win, negative for loss)
 * @property {Card[]} [winningCards] - The 5 cards forming the winning hand (only for winners)
 * @property {Disclosure} disclosure
 * @property {number} [bustedPosition] - Tournament finishing position (e.g., 6 for 6th place)
 * @property {import('./pre-action.js').PreAction} [preAction] - Pre-selected action for when turn arrives
 * @property {import('../decision-feedback.js').DecisionFeedback} [decisionFeedback] - At a bot table, how the learner's last action this hand compares with the engine's strategy
 */

/**
 * @typedef {EmptySeat|OccupiedSeat} Seat
 */

/**
 * Creates an empty seat
 * @returns {EmptySeat}
 */
export function empty() {
  return { empty: true };
}

/**
 * Creates an occupied seat with a player
 * @param {Player} player - Player object with id
 * @param {Cents} [stack] - Initial chip stack
 * @param {boolean} [sittingOut] - Whether player starts sitting out
 * @returns {OccupiedSeat}
 */
export function occupied(player, stack = 0, sittingOut = false) {
  return {
    empty: false,
    player,
    stack,
    bet: 0,
    totalInvested: 0,
    totalBuyIn: 0,
    handsPlayed: 0,
    cards: [],
    betting: "open",
    presence: sittingOut
      ? { kind: "sitting-out", missedBigBlind: false }
      : { kind: "playing" },
    disconnected: false,
    disclosure: { kind: "hidden" },
  };
}

/**
 * @param {OccupiedSeat} seat
 * @param {Cents} chipAmount
 */
export function addBuyIn(seat, chipAmount) {
  seat.stack += chipAmount;
  seat.totalBuyIn += chipAmount;
}

/**
 * Takes a finished hand off the seat: its cards, how it played and its result.
 * @param {OccupiedSeat} seat
 */
export function clearHand(seat) {
  seat.cards = [];
  seat.betting = "open";
  delete seat.lastAction;
  delete seat.handResult;
  delete seat.winningCards;
  seat.disclosure = { kind: "hidden" };
  delete seat.decisionFeedback;
}

/**
 * @param {OccupiedSeat} seat
 * @param {import('../decision-feedback.js').DecisionFeedback} feedback
 */
export function recordDecisionFeedback(seat, feedback) {
  seat.decisionFeedback = feedback;
}

/**
 * A player sitting out is dealt in only when they owe a blind.
 * @param {OccupiedSeat} seat
 */
export function isDealtIn(seat) {
  return !isSittingOut(seat) || seat.bet > 0;
}

/**
 * Resets seat state for a new hand (keeps player and stack)
 * @param {OccupiedSeat} seat
 */
export function resetForNewHand(seat) {
  clearHand(seat);
  seat.bet = 0;
  seat.totalInvested = 0;
  delete seat.preAction;
}

/**
 * The seat at an index the caller knows a player holds, such as the acting
 * seat, a blind or a pot winner.
 * @param {Seat[]} seats
 * @param {import('./seat-index.js').SeatIndex} index
 * @returns {OccupiedSeat}
 */
export function occupiedAt(seats, index) {
  const seat = seats[index];
  if (!seat || seat.empty) throw new Error("seat is empty");
  return seat;
}

/** @param {OccupiedSeat} seat */
export function isSittingOut(seat) {
  return seat.presence.kind === "sitting-out";
}

/**
 * Takes the seat's player out of the hands to come. One already out still
 * owes any big blind they missed.
 * @param {OccupiedSeat} seat
 */
export function sitOut(seat) {
  if (isSittingOut(seat)) return;
  seat.presence = { kind: "sitting-out", missedBigBlind: false };
}

/** @param {OccupiedSeat} seat */
export function owesMissedBigBlind({ presence }) {
  return presence.kind === "sitting-out" && presence.missedBigBlind;
}

/**
 * Whether the show-or-muck menu is open to the seat's player.
 * @param {Disclosure} disclosure
 * @returns {disclosure is OpenCardChoice}
 */
export function isOpenCardChoice(disclosure) {
  return disclosure.kind === "choosing" || disclosure.kind === "deciding";
}

/**
 * Why the seat's player cannot show or muck their hole cards now, or
 * undefined when they can.
 * @param {OccupiedSeat} seat
 * @param {import('./game.js').Phase} phase
 * @returns {string | undefined}
 */
export function whyCannotShowOrMuck(seat, phase) {
  const { kind } = seat.disclosure;
  if (kind === "revealed" || kind === "shown") {
    return "show cards choice already made";
  }
  if (
    !isOpenCardChoice(seat.disclosure) ||
    (seat.betting !== "folded" && phase !== "waiting")
  ) {
    return "can only show cards after folding or hand ends";
  }
  if (!hasInvestedInPot(seat)) return "must invest chips before showing cards";
  return undefined;
}

/**
 * Whether a folded player may still change which hole cards they show:
 * the choice is held until the hand ends.
 * @param {Disclosure} disclosure
 * @returns {disclosure is Extract<Disclosure, { kind: "choosing" | "held" }>}
 */
export function canToggleShownCards(disclosure) {
  return disclosure.kind === "choosing" || disclosure.kind === "held";
}

/**
 * Whether cards the seat's player chose to show are still up.
 * @param {OccupiedSeat} seat
 */
export function isShowingCards({ disclosure }) {
  return disclosure.kind === "shown" && disclosure.remainingTicks > 0;
}

/**
 * @param {CardSelection} selection
 */
export function showsBothCards(selection) {
  return selection[0] && selection[1];
}

/**
 * @param {CardSelection} selection
 * @returns {selection is ShownCards}
 */
export function showsAnyCard(selection) {
  return selection[0] || selection[1];
}

/**
 * Checks if a seat is active in the current hand (not folded, not sitting out, has player)
 * @param {Seat} seat
 * @returns {seat is OccupiedSeat}
 */
export function isActive(seat) {
  return !seat.empty && seat.betting !== "folded" && !isSittingOut(seat);
}

/**
 * Whether the seat is still in the hand. A player sitting out is only when
 * dealt in, after posting a tournament blind; the server acts for them.
 * @param {Seat} seat
 * @returns {seat is OccupiedSeat}
 */
export function isInHand(seat) {
  return (
    !seat.empty &&
    seat.betting !== "folded" &&
    (!isSittingOut(seat) || seat.cards.length > 0)
  );
}

/**
 * Checks if a seat can act (in the hand and not all-in)
 * @param {Seat} seat
 * @returns {seat is OccupiedSeat}
 */
export function canAct(seat) {
  return isInHand(seat) && seat.betting !== "all-in";
}

/**
 * @param {Seat} seat
 * @returns {seat is OccupiedSeat}
 */
export function isInBlindOrder(seat) {
  return (
    !seat.empty && seat.betting !== "folded" && (seat.stack > 0 || seat.bet > 0)
  );
}

/**
 * Checks whether a player has committed chips to the current hand.
 * Includes both chips still displayed as a bet and chips already collected.
 * @param {OccupiedSeat} seat
 * @returns {boolean}
 */
export function hasInvestedInPot(seat) {
  return seat.bet > 0 || seat.totalInvested > 0;
}
