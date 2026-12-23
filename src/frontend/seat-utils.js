import { formatAmount } from "./currency.js";

/** @param {number} position - A finishing place, 1 for first */
export function formatPosition(position) {
  const suffixes = ["th", "st", "nd", "rd"];
  const v = position % 100;
  const suffix = suffixes[(v - 20) % 10] ?? suffixes[v] ?? "th";
  return `${position}${suffix}`;
}

/**
 * @param {import('../backend/poker/types.js').Cents} result
 * @param {import('../backend/poker/types.js').Cents} [displayBigBlind]
 */
export function formatHandResult(result, displayBigBlind = 0) {
  if (result > 0) return `+${formatAmount(result, displayBigBlind)}`;
  if (result < 0) return `-${formatAmount(Math.abs(result), displayBigBlind)}`;
  return formatAmount(0, displayBigBlind);
}

/** @param {import('../backend/poker/types.js').Cents} result */
export function getResultClass(result) {
  if (result > 0) return "won";
  if (result < 0) return "lost";
  return "";
}

/**
 * How one of the player's hole cards shows their show-or-muck choice. While
 * the choice is open the card is a toggle; once it settles, a card the table
 * did not see turns face down.
 * @param {string} card
 * @param {{ show: [boolean, boolean], open: boolean }|undefined} choice
 * @param {number} index
 */
export function getHoleCardState(card, choice, index) {
  if (!choice) return { card, className: "", toggle: undefined };
  const shown = choice.show[index];
  const className = shown ? "card-choice card-choice--shown" : "card-choice";
  if (!choice.open) {
    return { card: shown ? card : "??", className, toggle: undefined };
  }
  return {
    card,
    className: `${className} card-choice--open`,
    toggle: {
      role: "button",
      tabindex: "0",
      pressed: String(shown),
      label: `Show ${index === 0 ? "left" : "right"} card when the hand ends`,
    },
  };
}

/**
 * @param {{ empty?: boolean, isCurrentPlayer?: boolean }[]} seats
 * @returns {import('../backend/poker/seat-index.js').SeatIndex | undefined}
 */
export function findOwnSeatIndex(seats) {
  const index = seats.findIndex((seat) => !seat.empty && seat.isCurrentPlayer);
  return index === -1
    ? undefined
    : /** @type {import('../backend/poker/seat-index.js').SeatIndex} */ (index);
}

/**
 * The viewer's own seat, which only the viewer's view marks as theirs.
 * @param {import('../backend/poker/player-view.js').ViewSeat[]} seats
 * @returns {{ index: import('../backend/poker/seat-index.js').SeatIndex, seat: import('../backend/poker/player-view.js').OwnViewSeat } | undefined}
 */
export function findOwnSeat(seats) {
  const index = findOwnSeatIndex(seats);
  if (index === undefined) return undefined;
  const seat =
    /** @type {import('../backend/poker/player-view.js').OwnViewSeat} */ (
      seats[index]
    );
  return { index, seat };
}

/**
 * @param {import('../backend/poker/player-view.js').ViewSeat[]} seats
 * @returns {boolean}
 */
export function holdsActiveSeat(seats) {
  return seats.some(
    (seat) =>
      !seat.empty &&
      seat.isCurrentPlayer &&
      !seat.sittingOut &&
      seat.bustedPosition === undefined,
  );
}

/**
 * Each seat's turn in a round of the deal, which goes one card at a time
 * around the table starting left of the button.
 * @param {import('../backend/poker/player-view.js').ViewSeat[]} seats
 * @param {number} button
 * @returns {{ turn: number | undefined, players: number }[]} turn is undefined for a seat dealt out
 */
export function getDealTurns(seats, button) {
  /** @type {(number | undefined)[]} */
  const turns = seats.map(() => undefined);
  let players = 0;
  for (let step = 1; step <= seats.length; step++) {
    const index = (button + step) % seats.length;
    const seat = seats[index];
    if (seat && !seat.empty && seat.cards.length > 0) turns[index] = players++;
  }
  return turns.map((turn) => ({ turn, players }));
}

/**
 * @param {import("../backend/poker/player-view.js").PlayerView["seats"]} seats
 */
export function findWinningCards(seats) {
  for (const seat of seats) {
    if (!seat.empty && seat.winningCards) return seat.winningCards;
  }
  return undefined;
}
