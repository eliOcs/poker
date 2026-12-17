import { html } from "lit";

/**
 * @typedef {import("../backend/learn-types.js").HandClass} HandClass
 * @typedef {import("../shared/percentage.js").Percentage} Percentage
 * @typedef {{ probability: Percentage }} RangeCell
 */

const RANKS = /** @type {import("../backend/poker/deck.js").Rank[]} */ ([
  ..."AKQJT98765432",
]);

/** @type {HandClass[]} */
export const HAND_ORDER = RANKS.flatMap((rank, row) =>
  RANKS.map(
    /** @returns {HandClass} */ (other, column) => {
      if (row === column) return /** @type {HandClass} */ (`${rank}${other}`);
      return /** @type {HandClass} */ (
        row < column ? `${rank}${other}s` : `${other}${rank}o`
      );
    },
  ),
);

/**
 * @template {RangeCell} T
 * @param {Partial<Record<HandClass, T>>} hands
 * @param {{ idPrefix: string, renderTooltip: (hand: HandClass, entry: T, percent: string) => unknown }} options
 */
export function renderOpponentRangeGrid(hands, { idPrefix, renderTooltip }) {
  const maxProbability = Math.max(
    ...Object.values(hands).map((hand) => hand.probability),
  );
  return html`
    <div class="learn-range-legend" aria-label="Opponent range legend">
      <span><i class="legend-likely" aria-hidden="true"></i>More likely</span>
      <span><i class="legend-unlikely" aria-hidden="true"></i>Less likely</span>
      <span
        ><i class="legend-unavailable" aria-hidden="true"></i>Not in range</span
      >
    </div>
    <div class="learn-range" role="group" aria-label="Opponent range chart">
      ${HAND_ORDER.map((hand) =>
        renderOpponentHand(
          hand,
          /** @type {T} */ (hands[hand]),
          maxProbability,
          idPrefix,
          renderTooltip,
        ),
      )}
    </div>
  `;
}

/**
 * @template {RangeCell} T
 * @param {HandClass} hand
 * @param {T} entry
 * @param {number} maxProbability
 * @param {string} idPrefix
 * @param {(hand: HandClass, entry: T, percent: string) => unknown} renderTooltip
 */
function renderOpponentHand(
  hand,
  entry,
  maxProbability,
  idPrefix,
  renderTooltip,
) {
  if (entry.probability === 0) {
    return html`<span
      class="legend-unavailable"
      title=${`${hand}: Not in range`}
      >${hand}</span
    >`;
  }
  const percent = entry.probability.toFixed(2);
  const likelihood = (100 * entry.probability) / maxProbability;
  const id = `${idPrefix}-${hand}`;
  return html`<div class="learn-opponent-cell">
    <button
      type="button"
      aria-label=${`${hand}: ${percent}% probability`}
      aria-describedby=${id}
      style=${`background: color-mix(in srgb, var(--color-success) ${likelihood}%, var(--color-error))`}
      @pointerenter=${showOpponentHand}
      @focus=${showOpponentHand}
      @click=${showOpponentHand}
      @pointerleave=${(/** @type {PointerEvent} */ event) => {
        const button = /** @type {HTMLElement} */ (event.currentTarget);
        if (!button.matches(":focus")) hideOpponentHand(event);
      }}
      @blur=${hideOpponentHand}
      @keydown=${(/** @type {KeyboardEvent} */ event) => {
        const button = /** @type {HTMLElement} */ (event.currentTarget);
        const tooltip = /** @type {HTMLElement} */ (button.nextElementSibling);
        if (event.key === "Escape" && tooltip.matches(":popover-open")) {
          event.stopPropagation();
          event.preventDefault();
          hideOpponentHand(event);
        }
      }}
    >
      ${hand}
    </button>
    <div id=${id} class="learn-hand-info" popover="auto" role="tooltip">
      ${renderTooltip(hand, entry, percent)}
    </div>
  </div>`;
}

/** @param {Event} event */
function showOpponentHand(event) {
  const button = /** @type {HTMLElement} */ (event.currentTarget);
  const tooltip = /** @type {HTMLElement} */ (button.nextElementSibling);
  tooltip.showPopover();
  const rect = button.getBoundingClientRect();
  const width = tooltip.offsetWidth;
  const height = tooltip.offsetHeight;
  tooltip.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8))}px`;
  const top = rect.top >= height + 8 ? rect.top - height - 8 : rect.bottom + 8;
  tooltip.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
}

/** @param {Event} event */
function hideOpponentHand(event) {
  const button = /** @type {HTMLElement} */ (event.currentTarget);
  /** @type {HTMLElement} */ (button.nextElementSibling).hidePopover();
}
