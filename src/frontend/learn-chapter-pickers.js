import { html } from "lit";
import "./card.js";

/**
 * The controls a chapter shows when Charon asks the learner to pick: the
 * cards of their best hand, the winner of a showdown, whose turn it is, or
 * an amount.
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
 * One button per choice, any of which answers Charon's question.
 * @template T
 * @param {{
 *   choices: { pick: T, label: string }[],
 *   busy: boolean,
 *   onPick: (pick: T) => void,
 * }} picker
 */
export function renderChoices({ choices, busy, onPick }) {
  return html`<section
    class="table-action-panel pick-one"
    style=${`--columns: ${pickerColumns(choices.length)}`}
  >
    ${choices.map(
      ({ pick, label }) =>
        html`<button
          class="button"
          ?disabled=${busy}
          @click=${() => {
            onPick(pick);
          }}
        >
          ${label}
        </button>`,
    )}
  </section>`;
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
  /** @type {{ pick: number | "split", label: string }[]} */
  const choices = seats.flatMap((seat, index) =>
    seat.empty || seat.folded
      ? []
      : [{ pick: index, label: seat.player.name ?? `Seat ${index + 1}` }],
  );
  if (split) choices.push({ pick: "split", label: "Split pot" });
  return renderChoices({ choices, busy, onPick });
}
