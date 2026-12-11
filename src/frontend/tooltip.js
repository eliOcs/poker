import { html } from "lit";
import { ICONS } from "./icons.js";

/**
 * @param {object} params
 * @param {string} params.id
 * @param {string} params.triggerLabel
 * @param {import("lit").TemplateResult} params.content
 */
export function renderTooltip({ id, triggerLabel, content }) {
  return html`<div class="tooltip-control">
    <button
      class="tooltip-trigger"
      type="button"
      aria-label=${triggerLabel}
      aria-describedby=${id}
    >
      ${ICONS.help}
    </button>
    <div class="tooltip" id=${id} role="tooltip">${content}</div>
  </div>`;
}
