import { html } from "lit";
import { renderModal } from "./modal.js";
import { readErrorMessage } from "./read-error-message.js";
import { renderOpponentRangeGrid } from "./opponent-range-grid.js";

/** @typedef {import("./index.js").Game} Game */
/** @typedef {import("../backend/bot-opponent-range.js").BotOpponentRange} BotOpponentRange */

/** @param {Game} game @param {number} seat */
export async function openOpponentRange(game, seat) {
  const pending = /** @type {const} */ ({ status: "loading", seat });
  game.opponentRange = pending;
  try {
    const id = /** @type {string} */ (game.gameId);
    const res = await fetch(`/api/learn/bots/${id}/seats/${seat}/range`);
    if (!res.ok)
      throw new Error(await readErrorMessage(res, "Could not load range"));
    const range = /** @type {BotOpponentRange} */ (await res.json());
    if (game.opponentRange === pending)
      game.opponentRange = { status: "loaded", seat, range };
  } catch (err) {
    const message = /** @type {Error} */ (err).message;
    if (game.opponentRange === pending)
      game.opponentRange = { status: "error", seat, message };
  }
}
/** @param {Game} game */
export function renderBotOpponentRangeModal(game) {
  const state = game.opponentRange;
  if (!state) return "";
  const title =
    state.status === "loaded"
      ? `${state.range.playerName} (${state.range.position}) — Expected range`
      : "Expected range";
  const content =
    state.status === "loading"
      ? html`<p role="status">Loading expected range…</p>`
      : state.status === "error"
        ? html`<p role="alert">${state.message}</p>`
        : html`<div class="learn-opponent-range">
            ${renderOpponentRangeGrid(state.range.hands, {
              idPrefix: "bot-opponent",
              renderTooltip: (hand, _entry, pct) =>
                html`<strong>${hand}: ${pct}% probability</strong>`,
            })}
            <p class="learn-disclaimer">
              Estimated from the solver’s strategy and this player’s actions so
              far, conditioned on the visible cards.
            </p>
          </div>`;
  return renderModal(title, () => (game.opponentRange = undefined), content);
}
