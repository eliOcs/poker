import { html } from "lit";
import "./card.js";

/**
 * The controls a chapter shows when Charon asks the learner to pick: the
 * cards of their best hand, the winner of a showdown, or whose turn it is.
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
 * Up to three choices share a row; more split into two even rows, so a
 * six-handed table's names still fit a phone.
 * @param {number} count
 * @returns {number}
 */
function pickerColumns(count) {
  return count <= 3 ? count : Math.ceil(count / 2);
}

/**
 * A button for each player still in the hand, and for a showdown's winner,
 * one for a tie.
 * @param {{
 *   seats: PlayerView["seats"],
 *   busy: boolean,
 *   split: boolean,
 *   onPick: (pick: number | "split") => void,
 * }} picker
 */
export function renderPlayerPicker({ seats, busy, split, onPick }) {
  const players = seats.flatMap((seat, index) =>
    seat.empty || seat.folded
      ? []
      : [{ index, name: seat.player.name ?? `Seat ${index + 1}` }],
  );
  /** @param {number | "split"} pick @param {string} label */
  const button = (pick, label) =>
    html`<button
      class="button"
      ?disabled=${busy}
      @click=${() => {
        onPick(pick);
      }}
    >
      ${label}
    </button>`;
  const buttons = [
    ...players.map(({ index, name }) => button(index, name)),
    ...(split ? [button("split", "Split pot")] : []),
  ];
  return html`<section
    class="table-action-panel pick-player"
    style=${`--columns: ${pickerColumns(buttons.length)}`}
  >
    ${buttons}
  </section>`;
}
