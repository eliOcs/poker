import { html } from "lit";
import { renderModal } from "./modal.js";
import { readErrorMessage } from "./read-error-message.js";
import { renderOpponentRangeGrid } from "./opponent-range-grid.js";
import { formatAmount } from "./currency.js";
import { SUIT_ICONS } from "./suit-icon.js";
import { RANK_DISPLAY, splitCard } from "../shared/cards.js";

/**
 * @typedef {import("./index.js").Game} Game
 * @typedef {import("../shared/cards.js").Card} Card
 * @typedef {import("../backend/learn-types.js").HandClass} HandClass
 * @typedef {import("../backend/bot-opponent-range.js").BotOpponentRange} BotOpponentRange
 * @typedef {import("../backend/bot-opponent-range.js").BotRangeAction} BotRangeAction
 * @typedef {import("../backend/bot-opponent-range.js").BotRangeHand} BotRangeHand
 * @typedef {import("../backend/bot-opponent-range.js").RangeStreet} RangeStreet
 */

/** @type {Record<RangeStreet, string>} */
const STREET_LABEL = {
  preflop: "Preflop",
  flop: "Flop",
  turn: "Turn",
  river: "River",
};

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

/** @param {BotRangeAction} entry @param {number | undefined} bb */
function formatRangeAction(entry, bb) {
  if (entry.action === "check") return "checked";
  const amt = formatAmount(entry.amount, bb);
  const verb = {
    call: `called ${amt}`,
    bet: `bet ${amt}`,
    raise: `raised to ${amt}`,
  }[entry.action];
  return entry.isAllIn ? `${verb} (all-in)` : verb;
}

/** @param {readonly BotRangeAction[]} actions @param {number | undefined} bb */
function formatActionSummary(actions, bb) {
  /** @type {Array<{ street: RangeStreet, parts: string[] }>} */
  const groups = [];
  for (const entry of actions) {
    const text = formatRangeAction(entry, bb);
    const last = groups.at(-1);
    if (last?.street === entry.street) last.parts.push(text);
    else groups.push({ street: entry.street, parts: [text] });
  }
  return groups
    .map((g) => `${STREET_LABEL[g.street]}: ${g.parts.join(", ")}`)
    .join(" · ");
}

/** @param {Card} card */
function renderCard(card) {
  const [rank, suit] = splitCard(card);
  return html`<span
    class="bot-range-card ${"hd".includes(suit) ? "bot-range-card--red" : ""}"
    >${RANK_DISPLAY[rank]}${SUIT_ICONS[suit]}</span
  >`;
}

/** @param {HandClass} hand @param {BotRangeHand} entry @param {string} pct @param {RangeStreet} street */
function renderTooltip(hand, entry, pct, street) {
  const { combinations, blockedCombinations, combos } = entry;
  const removal =
    street === "preflop" ? "your cards" : "the board and your cards";
  return html`
    <strong>${hand}: ${pct}% probability</strong>
    <p>
      ${combinations} available
      ${combinations === 1 ? "combination" : "combinations"}${
        blockedCombinations > 0 ? ` after removing ${removal}` : ""
      }.
    </p>
    ${
      combos
        ? html`<ul class="bot-range-combos" aria-label="Specific combinations">
            ${combos.map(
              (c) =>
                html`<li>
                  <span class="bot-range-combo-cards"
                    >${renderCard(c.cards[0])}${renderCard(c.cards[1])}</span
                  ><span>${c.probability.toFixed(2)}%</span>
                </li>`,
            )}
          </ul>`
        : ""
    }
  `;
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
            <p class="bot-range-actions">
              ${formatActionSummary(state.range.actions, game.displayBigBlind)}
            </p>
            ${renderOpponentRangeGrid(state.range.hands, {
              idPrefix: "bot-opponent",
              renderTooltip: (hand, entry, pct) =>
                renderTooltip(hand, entry, pct, state.range.street),
            })}
            <p class="learn-disclaimer">
              Estimated from the solver’s strategy and this player’s actions so
              far, conditioned on the visible cards.
            </p>
          </div>`;
  return renderModal(title, () => (game.opponentRange = undefined), content);
}
