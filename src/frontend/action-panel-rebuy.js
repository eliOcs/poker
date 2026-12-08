import { html } from "lit";

/** @param {Pick<import('./action-panel.js').ActionPanel, "sendAction">} panel */
export function renderRebuyDecision(panel) {
  return html`
    <div class="action-row game-action-row">
      <button
        type="button"
        class="button button--muted button--full-width"
        data-intent="leave"
        @click=${() => {
          panel.sendAction({ action: "leave" });
        }}
      >
        Leave
      </button>
      <button
        type="button"
        class="button button--success button--full-width"
        data-intent="rebuy"
        @click=${() => {
          panel.sendAction({ action: "rebuy" });
        }}
      >
        Rebuy
      </button>
    </div>
  `;
}
