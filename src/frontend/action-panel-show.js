import { html } from "lit";

/**
 * @typedef {import('../backend/poker/deck.js').Card | typeof import('../backend/poker/deck.js').HIDDEN} ShownCard
 * @typedef {typeof import('../backend/poker/deck.js').HIDDEN} Hidden
 * @typedef {import('../backend/poker/player-view.js').ActionShowCard1
 *   | import('../backend/poker/player-view.js').ActionShowCard2
 *   | import('../backend/poker/player-view.js').ActionShowBothCards} ShowAction
 * @typedef {{ action: "muck", cards: [Hidden, Hidden] } | ShowAction} CardAction
 */

/**
 * @param {Pick<import('./action-panel.js').ActionPanel, "sendAction">} panel
 * @param {import('./action-panel-betting.js').ActionMap} actionMap
 */
export function renderShowButtons(panel, actionMap) {
  /** @type {CardAction[]} */
  const muck = actionMap.muck ? [{ action: "muck", cards: ["??", "??"] }] : [];
  /** @type {CardAction[]} */
  const shows = [
    actionMap.showCard1,
    actionMap.showCard2,
    actionMap.showBothCards,
  ].filter((action) => action !== undefined);
  const cardActions = [...muck, ...shows];

  if (cardActions.length === 0) return;

  return html`
    <div class="action-row game-action-row">
      ${cardActions.map(
        (entry) => html`
          <button
            type="button"
            class="button ${
              entry.action === "muck" ? "button--success" : "button--action"
            } button--full-width"
            data-intent=${entry.action}
            @click=${() => {
              panel.sendAction({ action: entry.action });
            }}
          >
            <span class="show-action">
              <span>${entry.action === "muck" ? "Muck" : "Show"}</span>
              <span class="show-cards">
                ${entry.cards.map(
                  (/** @type {ShownCard} */ card) =>
                    html`<phg-card
                      .card=${card}
                      noAnimation
                      size="small"
                    ></phg-card>`,
                )}
              </span>
            </span>
          </button>
        `,
      )}
    </div>
  `;
}
