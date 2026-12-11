import { formatCurrency } from "../shared/currency.js";
import { drawCard, drawCardSlot } from "./card-image.js";
import {
  AVATAR_SIZE,
  COLORS,
  FONT,
  MARGIN,
  PREVIEW_HEIGHT,
  TEXT_WIDTH,
  TEXT_X,
  createPreviewCard,
  drawName,
  drawRow,
} from "./preview-card.js";

/**
 * @typedef {import("@napi-rs/canvas").SKRSContext2D} Context
 * @typedef {import("../shared/hand-preview.js").HandPreview} HandPreview
 * @typedef {import("../shared/hand-preview.js").HandWinner} HandWinner
 */

const BOARD_SIZE = 5;
const BOARD_CARD = { width: 92, height: 124, gap: 8 };
const HOLE_CARD = { width: 136, height: 184, gap: 12 };

/**
 * A hand's link-preview picture, as anyone not at the table saw it: the
 * biggest winner's avatar holding their cards, what they won, with which
 * hand, and the board.
 * @param {HandPreview} hand
 * @param {import("../shared/avatar.js").AvatarConfiguration} [avatar] - the biggest winner's
 * @returns {Promise<Buffer>}
 */
export async function renderHandPreviewImage(hand, avatar) {
  const { canvas, context } = await createPreviewCard(avatar);
  // Every hand has a winner.
  const winner = /** @type {HandWinner} */ (hand.winners[0]);
  const winning = new Set(hand.winningCards);
  drawHoleCards(context, winner.cards, winning);
  drawName(
    context,
    new Intl.ListFormat("en-US").format(hand.winners.map(({ name }) => name)),
  );
  const won = hand.winners.reduce((total, { won }) => total + won, 0);
  drawRow(context, 0, "Wins", formatCurrency(won), COLORS.positive);
  drawHandRank(context, hand);
  drawBoard(context, hand.board, winning);
  return canvas.encode("png");
}

/**
 * The winner holds their cards in front of their avatar.
 * @param {Context} context
 * @param {import("../shared/hand-preview.js").DealtCards} cards
 * @param {Set<string>} winning
 */
function drawHoleCards(context, cards, winning) {
  const width =
    cards.length * (HOLE_CARD.width + HOLE_CARD.gap) - HOLE_CARD.gap;
  const left = Math.round(MARGIN + (AVATAR_SIZE - width) / 2);
  cards.forEach((card, index) => {
    drawCard(
      context,
      {
        x: left + index * (HOLE_CARD.width + HOLE_CARD.gap),
        y: MARGIN + AVATAR_SIZE - HOLE_CARD.height + 24,
        width: HOLE_CARD.width,
        height: HOLE_CARD.height,
      },
      card,
      winning.has(card),
    );
  });
}

/**
 * The winners' hand when they share one, or how a hand nobody showed
 * was won.
 * @param {Context} context
 * @param {HandPreview} hand
 */
function drawHandRank(context, { winners }) {
  const ranks = new Set(winners.map(({ handRank }) => handRank));
  const [rank] = ranks;
  const text = ranks.size > 1 ? undefined : (rank ?? "Everyone else folded");
  if (!text) return;
  context.font = `24px "${FONT}"`;
  context.fillStyle = COLORS.value;
  context.fillText(text, TEXT_X, 396, TEXT_WIDTH);
}

/**
 * @param {Context} context
 * @param {import("../shared/hand-preview.js").Card[]} board
 * @param {Set<string>} winning
 */
function drawBoard(context, board, winning) {
  const y = PREVIEW_HEIGHT - MARGIN - BOARD_CARD.height;
  for (let index = 0; index < BOARD_SIZE; index += 1) {
    const box = {
      x: TEXT_X + index * (BOARD_CARD.width + BOARD_CARD.gap),
      y,
      width: BOARD_CARD.width,
      height: BOARD_CARD.height,
    };
    const card = board[index];
    if (card) drawCard(context, box, card, winning.has(card));
    else drawCardSlot(context, box);
  }
}
