import { html } from "lit";
import { ICONS } from "./icons.js";

/**
 * @typedef {import('../backend/learn-types.js').StrategyGrade} StrategyGrade
 * @typedef {import('../backend/learn-types.js').Percentage} Percentage
 * @typedef {"fold" | "call" | "raise"} Legend
 * @typedef {object} StrategyRow
 * @property {string} label
 * @property {Percentage} frequency
 * @property {Legend} legend
 * @property {boolean} [chosen]
 */

const GRADES = {
  optimal: { label: "Optimal", icon: ICONS.check },
  close: { label: "Close", icon: ICONS.minus },
  suboptimal: { label: "Not optimal", icon: ICONS.close },
};

/** @param {StrategyGrade} grade */
export function renderGrade(grade) {
  const { label, icon } = GRADES[grade];
  return html`<h2 class=${`learn-grade learn-grade--${grade}`}>
    ${icon} ${label}
  </h2>`;
}

/**
 * @param {Percentage} frequency
 * @param {Legend} legend
 */
export function renderFrequency(frequency, legend) {
  const points = Math.round(frequency);
  return html`<span class="learn-frequency">
    <i
      class=${`legend-${legend}`}
      style=${`width: ${points}%`}
      aria-hidden="true"
    ></i>
    <span class="pixel-label">${points}%</span>
  </span>`;
}

/**
 * @param {string} label
 * @param {StrategyRow[]} rows
 * @param {{ showTitle?: boolean, footer?: unknown }} [options]
 */
export function renderStrategyChart(
  label,
  rows,
  { showTitle = true, footer = "" } = {},
) {
  return html`<section class="learn-strategy" aria-label=${label}>
    ${showTitle ? html`<h3>${label}</h3>` : ""}
    <ul class="learn-strategy-actions">
      ${rows.map(
        (row) =>
          html`<li class=${row.chosen ? "learn-strategy-chosen" : ""}>
            <span class="pixel-label">${row.label}</span>
            ${renderFrequency(row.frequency, row.legend)}
          </li>`,
      )}
    </ul>
    ${footer}
  </section>`;
}
