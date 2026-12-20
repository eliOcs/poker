import { html } from "lit";
import { HAND_RANKING_EXAMPLES } from "../hand-ranking-examples.js";
import "../card.js";

/** @typedef {import("../../backend/poker/deck.js").Card} Card */
/** @typedef {import("../../backend/poker/hand-rankings.js").HandName} HandName */

/** @type {Record<HandName, { name: string, rule: string }>} */
const HAND_RULES = {
  "royal flush": {
    name: "Royal flush",
    rule: "A, K, Q, J and 10 of one suit.",
  },
  "straight flush": {
    name: "Straight flush",
    rule: "five cards in a row of one suit.",
  },
  "4 of a kind": { name: "Four of a kind", rule: "four cards of one rank." },
  "full house": { name: "Full house", rule: "three of a kind and a pair." },
  flush: { name: "Flush", rule: "five cards of one suit." },
  straight: {
    name: "Straight",
    rule: "five cards in a row. An ace can start one (A, 2, 3, 4, 5) or end one (10, J, Q, K, A).",
  },
  "3 of a kind": { name: "Three of a kind", rule: "three cards of one rank." },
  "2 pair": { name: "Two pair", rule: "two pairs of different ranks." },
  pair: { name: "One pair", rule: "two cards of one rank." },
  "high card": { name: "High card", rule: "none of the above." },
};

/**
 * Cards drawn as on the table. The text around them says what they show, so
 * screen readers skip them.
 * @param {Card[]} cards
 * @param {{ highlighted?: Card[], madeCards?: number }} [options]
 *   `highlighted` cards get the gold border; cards past `madeCards` are kickers.
 */
export function renderCards(
  cards,
  { highlighted = [], madeCards = cards.length } = {},
) {
  return html`<span class="cards" aria-hidden="true">
    ${cards.map(
      (card, index) =>
        html`<phg-card
          class=${index < madeCards ? "" : "kicker"}
          .card=${card}
          ?winning=${highlighted.includes(card)}
          noAnimation
        ></phg-card>`,
    )}
  </span>`;
}

/**
 * A showdown: the board above each player's hole cards, the cards that make
 * the winning hand outlined.
 * @param {{
 *   board: Card[],
 *   players: { cards: Card[], label: string }[],
 *   winning: Card[],
 *   caption: string,
 * }} showdown
 */
export function renderShowdown({ board, players, winning, caption }) {
  return html`<figure>
    <figure>
      ${renderCards(board, { highlighted: winning })}
      <figcaption>The board</figcaption>
    </figure>
    <div class="figure-row">
      ${players.map(
        ({ cards, label }) =>
          html`<figure>
            ${renderCards(cards, { highlighted: winning })}
            <figcaption>${label}</figcaption>
          </figure>`,
      )}
    </div>
    <figcaption>${caption}</figcaption>
  </figure>`;
}

/** Every kind of hand, strongest first, each with an example and its rule. */
export function renderHandRankings() {
  return html`<ol class="hand-ranking-list">
    ${HAND_RANKING_EXAMPLES.map(
      ({ handName, cards, madeCards }) =>
        html`<li>
          ${renderCards(cards, { madeCards })}
          <span class="hand-rule"
            ><strong>${HAND_RULES[handName].name}:</strong>
            ${HAND_RULES[handName].rule}</span
          >
        </li>`,
    )}
  </ol>`;
}
