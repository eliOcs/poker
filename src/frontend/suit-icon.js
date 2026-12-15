import { html } from "lit";
import { SUIT_SYMBOLS } from "../shared/cards.js";
import { SUIT_GRID, getSuitRects, getSuitSize } from "../shared/suit-pixels.js";

/** @typedef {import("../backend/poker/deck.js").Suit} Suit */

/**
 * The suit in pixels, keeping its symbol as text for screen readers.
 * @param {Suit} suit
 */
function createSuitIcon(suit) {
  const { columns, rows } = getSuitSize(suit);
  const left = (columns - SUIT_GRID) / 2;
  const top = (rows - SUIT_GRID) / 2;
  // Snapping each row separately makes opposite edges uneven at fractional scales.
  const path = getSuitRects(suit)
    .map(([x, y, width, height]) => `M${x} ${y}h${width}v${height}H${x}Z`)
    .join("");
  return html`<svg
      viewBox="${left} ${top} ${SUIT_GRID} ${SUIT_GRID}"
      aria-hidden="true"
    >
      <path d=${path} fill="currentColor" /></svg
    ><span class="suit-name">${SUIT_SYMBOLS[suit]}</span>`;
}

/** @type {Record<Suit, import("lit").TemplateResult>} */
export const SUIT_ICONS = {
  h: createSuitIcon("h"),
  d: createSuitIcon("d"),
  c: createSuitIcon("c"),
  s: createSuitIcon("s"),
};
