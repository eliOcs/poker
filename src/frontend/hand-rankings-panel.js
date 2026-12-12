import { html, LitElement } from "lit";
import { ICONS } from "./icons.js";
import { formatAmount } from "./currency.js";
import { fractionToPercentage } from "../shared/percentage.js";
import "./card.js";

/** @typedef {import("../backend/poker/hand-rankings.js").HandName} HandName */
/** @typedef {import("../backend/poker/river-odds.js").RiverOdds} RiverOdds */
/** @typedef {import("../backend/poker/river-outcomes.js").ExampleCard} ExampleCard */
/** @typedef {import("../backend/poker/deck.js").Card} Card */
/** @typedef {import("../backend/poker/deck.js").Rank} Rank */
/** @typedef {import("../backend/poker/deck.js").Suit} Suit */
/** @typedef {import("../backend/poker/pot-odds.js").PotOdds} PotOdds */
/** @typedef {import("../backend/poker/types.js").Cents} Cents */

/**
 * Poker hands from strongest to weakest. `madeCards` is how many leading
 * cards form the hand; the rest are kickers and render faded.
 * @type {{ handName: HandName, name: string, cards: Card[], madeCards: number }[]}
 */
const HAND_RANKINGS = [
  {
    handName: "royal flush",
    name: "Royal Flush",
    cards: ["Ts", "Js", "Qs", "Ks", "As"],
    madeCards: 5,
  },
  {
    handName: "straight flush",
    name: "Straight Flush",
    cards: ["5c", "6c", "7c", "8c", "9c"],
    madeCards: 5,
  },
  {
    handName: "4 of a kind",
    name: "Four of a Kind",
    cards: ["Ad", "Ac", "Ah", "As", "8c"],
    madeCards: 4,
  },
  {
    handName: "full house",
    name: "Full House",
    cards: ["Kc", "Kh", "Ks", "Tc", "Ts"],
    madeCards: 5,
  },
  {
    handName: "flush",
    name: "Flush",
    cards: ["Qc", "8c", "6c", "4c", "3c"],
    madeCards: 5,
  },
  {
    handName: "straight",
    name: "Straight",
    cards: ["2d", "3c", "4s", "5d", "6c"],
    madeCards: 5,
  },
  {
    handName: "3 of a kind",
    name: "Three of a Kind",
    cards: ["Jd", "Jc", "Jh", "5c", "8d"],
    madeCards: 3,
  },
  {
    handName: "2 pair",
    name: "Two Pair",
    cards: ["6s", "6c", "Tc", "Td", "Kd"],
    madeCards: 4,
  },
  {
    handName: "pair",
    name: "Pair",
    cards: ["Ah", "Ac", "2d", "6h", "8s"],
    madeCards: 2,
  },
  {
    handName: "high card",
    name: "High Card",
    cards: ["Kh", "Jd", "Tc", "6h", "3d"],
    madeCards: 1,
  },
];

/**
 * A card as the panel draws it: a whole card, dealt or still to come, or a
 * card to come of which only a rank, a suit or nothing is required.
 * @typedef {{ card: Card, undealt: boolean }
 *   | { card: `${Rank}*` | `*${Suit}` | "*", undealt: true }} ShownCard
 */

/**
 * @param {ExampleCard} card
 * @returns {ShownCard}
 */
function toShownCard(card) {
  switch (card.kind) {
    case "dealt":
      return { card: card.card, undealt: false };
    case "needed":
      return { card: card.card, undealt: true };
    case "rank":
      return { card: `${card.rank}*`, undealt: true };
    case "suit":
      return { card: `*${card.suit}`, undealt: true };
    case "any":
      return { card: "*", undealt: true };
  }
}

/**
 * @param {number} probability - From 0 to 1
 * @returns {string}
 */
function formatProbability(probability) {
  if (probability === 0 || probability === 1) return `${probability * 100}%`;
  if (probability < 0.001) return "<0.1%";
  if (probability > 0.999) return ">99.9%";
  return `${(probability * 100).toFixed(1)}%`;
}

class HandRankingsPanel extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      handName: { type: String },
      odds: { type: Object },
      potOdds: { type: Object },
      displayBigBlind: { type: Number },
    };
  }

  constructor() {
    super();
    /** @type {HandName | undefined} The current player's hand, highlighted. */
    this.handName = undefined;
    /** @type {RiverOdds | undefined} While learning: the chance of ending with each hand, shown with the player's own cards. */
    this.odds = undefined;
    /** @type {PotOdds | undefined} While learning and facing a bet: the price of calling. */
    this.potOdds = undefined;
    /** @type {Cents} */
    this.displayBigBlind = 0;
  }

  renderPotOdds() {
    if (!this.potOdds) return "";
    const { call, pot } = this.potOdds;
    /** @param {Cents} cents */
    const amount = (cents) => formatAmount(cents, this.displayBigBlind);
    const needed = `${Math.round(fractionToPercentage(call / (pot + call)))}%`;
    return html`<div class="pot-odds">
      <p>Call ${amount(call)} to win ${amount(pot)}</p>
      <p class="pot-odds-formula">
        ${amount(call)} ÷ (${amount(pot)} + ${amount(call)}) =
        <strong>${needed}</strong> to break even
      </p>
    </div>`;
  }

  /**
   * @param {(typeof HAND_RANKINGS)[number]} ranking
   */
  renderHand({ handName, name, cards, madeCards }) {
    const odds = this.odds?.[handName];
    /** @type {ShownCard[]} */
    const shownCards = odds
      ? odds.example.map(toShownCard)
      : cards.map((card) => ({ card, undealt: false }));
    const classes = [
      handName === this.handName ? "current" : "",
      this.odds && !odds ? "impossible" : "",
    ];
    return html`
      <li
        class=${classes.filter(Boolean).join(" ")}
        aria-current=${handName === this.handName ? "true" : "false"}
      >
        <span class="hand-cards">
          ${shownCards.map(
            ({ card, undealt }, cardIndex) =>
              html`<phg-card
                class=${cardIndex < madeCards ? "" : "kicker"}
                .card=${card}
                ?undealt=${undealt}
                noAnimation
                size="medium"
              ></phg-card>`,
          )}
        </span>
        <span class="hand-name">${name}</span>
        ${
          this.odds
            ? html`<span class="hand-probability"
                >${formatProbability(odds?.probability ?? 0)}</span
              >`
            : ""
        }
      </li>
    `;
  }

  render() {
    return html`
      <div class="hand-rankings">
        <div class="axis strength-axis">
          ${ICONS.up}
          <span class="axis-label">Best</span>
          <span class="axis-line"></span>
          <span class="axis-label">Worst</span>
          ${ICONS.down}
        </div>
        <ol>
          ${HAND_RANKINGS.map((ranking) => this.renderHand(ranking))}
        </ol>
      </div>
      ${this.renderPotOdds()}
    `;
  }
}

customElements.define("phg-hand-rankings-panel", HandRankingsPanel);
