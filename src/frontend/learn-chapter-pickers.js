import { html } from "lit";
import "./card.js";

/**
 * The controls a chapter shows when Charon asks the learner to pick: the
 * cards of their best hand, or the winner of a showdown.
 * @typedef {import('../backend/poker/player-view.js').PlayerView} PlayerView
 * @typedef {import('../backend/poker/deck.js').Card} Card
 */

/**
 * The learner's seven cards, to pick five from.
 * @param {{
 *   cards: Card[],
 *   picked: Card[],
 *   busy: boolean,
 *   onToggle: (card: Card) => void,
 *   onConfirm: () => void,
 * }} picker
 */
export function renderCardPicker({ cards, picked, busy, onToggle, onConfirm }) {
  return html`<section class="table-action-panel">
    <div class="pick-cards" role="group" aria-label="Your seven cards">
      ${cards.map(
        (card) =>
          html`<button
            class="pick-card"
            aria-pressed=${picked.includes(card)}
            @click=${() => {
              onToggle(card);
            }}
          >
            <phg-card
              .card=${card}
              ?winning=${picked.includes(card)}
              noAnimation
            ></phg-card>
          </button>`,
      )}
    </div>
    <button
      class="button button--primary"
      ?disabled=${busy || picked.length < 5}
      @click=${onConfirm}
    >
      Confirm
    </button>
  </section>`;
}

/**
 * A button for each player with a hand to compare, and one for a tie.
 * @param {{
 *   seats: PlayerView["seats"],
 *   busy: boolean,
 *   onPick: (winner: number | "split") => void,
 * }} picker
 */
export function renderWinnerPicker({ seats, busy, onPick }) {
  const players = seats.flatMap((seat, index) =>
    seat.empty || seat.folded
      ? []
      : [{ index, name: seat.player.name ?? `Seat ${index + 1}` }],
  );
  /** @param {number | "split"} winner @param {string} label */
  const pick = (winner, label) =>
    html`<button
      class="button"
      ?disabled=${busy}
      @click=${() => {
        onPick(winner);
      }}
    >
      ${label}
    </button>`;
  return html`<section class="table-action-panel pick-winner">
    ${players.map(({ index, name }) => pick(index, name))}
    ${pick("split", "Split pot")}
  </section>`;
}
