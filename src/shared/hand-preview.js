/**
 * What a link to a hand may tell anyone, at the table or not: the board, who
 * won what, and the cards shown at showdown.
 * @typedef {import("../backend/poker/deck.js").Card} Card
 * @typedef {import("../backend/poker/hand-history/view.js").DealtCards} DealtCards
 * @typedef {import("../backend/poker/hand-history/view.js").HistoryView} HistoryView
 * @typedef {import("../backend/poker/hand-history/view.js").HistoryOccupiedSeat} HistoryOccupiedSeat
 * @typedef {import("../backend/poker/types.js").Cents} Cents
 * @typedef {{ id: string, name: string, won: Cents, handRank?: string, cards: DealtCards }} HandWinner
 * @typedef {{ name: string, cards: Card[] }} ShownHand
 * @typedef {{ tableId: string, handNumber: number, board: Card[], winningCards: Card[], winners: HandWinner[], shown: ShownHand[] }} HandPreview
 */

/**
 * The biggest winner comes first.
 * @param {HistoryView} view
 * @param {string} tableId
 * @param {number} handNumber
 * @returns {HandPreview}
 */
export function summarizeHand(view, tableId, handNumber) {
  const seats = view.seats.filter(
    /** @returns {seat is HistoryOccupiedSeat} */ (seat) => !seat.empty,
  );
  return {
    tableId,
    handNumber,
    board: view.board.cards,
    winningCards: view.winningCards ?? [],
    winners: seats
      .filter((seat) => seat.isWinner)
      .map((seat) => ({
        id: seat.player.id,
        name: seat.player.name,
        // A winner always won something.
        won: /** @type {Cents} */ (seat.handResult),
        ...(seat.handRank === undefined ? {} : { handRank: seat.handRank }),
        cards: seat.cards,
      }))
      .sort((a, b) => b.won - a.won),
    shown: seats.flatMap((seat) =>
      isShown(seat.cards)
        ? [{ name: seat.player.name, cards: seat.cards }]
        : [],
    ),
  };
}

/**
 * @param {DealtCards} cards
 * @returns {cards is Card[]}
 */
function isShown(cards) {
  return cards.length > 0 && cards.every((card) => card !== "??");
}
