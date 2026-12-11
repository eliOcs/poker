import { RANK_DISPLAY, splitCard } from "../shared/cards.js";
import { SUIT_GRID, getSuitRects, getSuitSize } from "../shared/suit-pixels.js";
import { FONT } from "./preview-card.js";

/**
 * @typedef {import("@napi-rs/canvas").SKRSContext2D} Context
 * @typedef {import("./poker/deck.js").Card} Card
 * @typedef {import("./poker/deck.js").Suit} Suit
 * @typedef {{ x: number, y: number, width: number, height: number }} Box
 */

/** The browser's card colors, from base.css. */
const COLORS = {
  face: "#f0f0f0",
  border: "#0f0f1a",
  winning: "#f4a020",
  red: "#cc3333",
  black: "#0f0f1a",
  back: "#3366cc",
  backStripes: "#8844aa",
  slot: "#2d2d44",
};

/** @type {Record<Suit, string>} */
const SUIT_COLORS = {
  h: COLORS.red,
  d: COLORS.red,
  c: COLORS.black,
  s: COLORS.black,
};

/**
 * Draws a card as the browser does: its face, or its back while hidden.
 * @param {Context} context
 * @param {Box} box
 * @param {Card | "??"} card
 * @param {boolean} [winning] - whether it makes the winning hand
 */
export function drawCard(context, box, card, winning = false) {
  const border = Math.round(box.width / 18);
  context.fillStyle = winning ? COLORS.winning : COLORS.border;
  context.fillRect(box.x, box.y, box.width, box.height);
  const inner = {
    x: box.x + border,
    y: box.y + border,
    width: box.width - 2 * border,
    height: box.height - 2 * border,
  };
  if (card === "??") {
    drawBack(context, inner);
    return;
  }
  const [rank, suit] = splitCard(card);
  context.fillStyle = COLORS.face;
  context.fillRect(inner.x, inner.y, inner.width, inner.height);
  context.fillStyle = SUIT_COLORS[suit];
  const rankSize = Math.round(box.width / 3);
  const pixel = Math.floor((box.width * 0.6) / SUIT_GRID);
  // The rank and the suit's room, a pixel apart, center on the card.
  const rankTop = Math.round(
    box.y + (box.height - rankSize - (SUIT_GRID + 1) * pixel) / 2,
  );
  context.font = `${rankSize}px "${FONT}"`;
  context.textAlign = "center";
  context.textBaseline = "top";
  context.fillText(RANK_DISPLAY[rank], box.x + box.width / 2, rankTop);
  context.textAlign = "left";
  drawSuit(context, box, suit, {
    top: rankTop + rankSize + pixel,
    pixel,
  });
}

/**
 * An empty place on the board, for a card the hand never dealt.
 * @param {Context} context
 * @param {Box} box
 */
export function drawCardSlot(context, box) {
  const border = Math.round(box.width / 18);
  context.fillStyle = COLORS.slot;
  context.fillRect(box.x, box.y, box.width, box.height);
  context.fillStyle = COLORS.border;
  context.fillRect(
    box.x + border,
    box.y + border,
    box.width - 2 * border,
    box.height - 2 * border,
  );
}

/**
 * Draws the suit in whole pixels, centered in the room the tallest suit
 * takes, as the browser does.
 * @param {Context} context
 * @param {Box} box
 * @param {Suit} suit
 * @param {{ top: number, pixel: number }} room - where the room starts, and its pixel size
 */
function drawSuit(context, box, suit, { top, pixel }) {
  const { columns, rows } = getSuitSize(suit);
  const left = Math.round(box.x + (box.width - columns * pixel) / 2);
  const suitTop = top + ((SUIT_GRID - rows) * pixel) / 2;
  for (const [x, y, width, height] of getSuitRects(suit)) {
    context.fillRect(
      left + x * pixel,
      Math.round(suitTop + y * pixel),
      width * pixel,
      height * pixel,
    );
  }
}

/**
 * The browser's back: blue, crossed by purple stripes.
 * @param {Context} context
 * @param {Box} box
 */
function drawBack(context, box) {
  const stripe = Math.max(4, Math.round(box.width / 12));
  context.fillStyle = COLORS.back;
  context.fillRect(box.x, box.y, box.width, box.height);
  context.fillStyle = COLORS.backStripes;
  for (let offset = stripe; offset < box.width; offset += 2 * stripe) {
    const width = Math.min(stripe, box.width - offset);
    context.fillRect(box.x + offset, box.y, width, box.height);
  }
  for (let offset = stripe; offset < box.height; offset += 2 * stripe) {
    const height = Math.min(stripe, box.height - offset);
    context.fillRect(box.x, box.y + offset, box.width, height);
  }
}
