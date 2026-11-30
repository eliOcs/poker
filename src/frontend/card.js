import { html, LitElement } from "lit";

/** @typedef {import("../backend/poker/deck.js").Rank} Rank */
/** @typedef {import("../backend/poker/deck.js").Suit} Suit */

/** @type {Record<Suit, string>} */
const SUIT_SYMBOLS = {
  h: "♥",
  d: "♦",
  c: "♣",
  s: "♠",
};

/** @type {Record<Suit, "red" | "black">} */
const SUIT_COLORS = { h: "red", d: "red", c: "black", s: "black" };

/** @type {Record<Rank, string>} */
const RANK_DISPLAY = {
  A: "A",
  K: "K",
  Q: "Q",
  J: "J",
  T: "10",
  9: "9",
  8: "8",
  7: "7",
  6: "6",
  5: "5",
  4: "4",
  3: "3",
  2: "2",
};

/**
 * @param {string} face
 * @returns {[Rank, Suit] | [Rank, "*"] | ["*", Suit] | ["", "*"]}
 */
function splitFace(face) {
  if (face === "*") return ["", "*"];
  const rank = face.slice(0, -1);
  const suit = face.slice(-1);
  if (isRank(rank)) {
    if (suit === "*") return [rank, suit];
    if (isSuit(suit)) return [rank, suit];
  }
  if (rank === "*" && isSuit(suit)) return [rank, suit];
  throw new Error(`invalid card face ${face}`);
}

/**
 * @param {string} rank
 * @returns {rank is Rank}
 */
function isRank(rank) {
  return Object.hasOwn(RANK_DISPLAY, rank);
}

/**
 * @param {string} suit
 * @returns {suit is Suit}
 */
function isSuit(suit) {
  return Object.hasOwn(SUIT_SYMBOLS, suit);
}

const WILDCARD = html`<span class="wildcard">*</span>`;

/** @param {Rank | "*" | ""} rank */
function renderRank(rank) {
  if (rank === "*") return WILDCARD;
  return rank && RANK_DISPLAY[rank];
}

/** @param {Suit | "*"} suit */
function renderSuit(suit) {
  return suit === "*" ? WILDCARD : SUIT_SYMBOLS[suit];
}

class Card extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      card: { type: Object },
      winning: { type: Boolean },
      noAnimation: { type: Boolean },
      undealt: { type: Boolean },
      size: { type: String, reflect: true },
      _flipping: { state: true },
      _dealing: { state: true },
    };
  }

  constructor() {
    super();
    this.card = undefined;
    this.winning = false;
    this.noAnimation = false;
    /** A card still to come, drawn as an outline. With `noAnimation`, its rank, suit or both may be "*". */
    this.undealt = false;
    this.size = "large";
    this._prevCard = undefined;
    /** @type {string|undefined} The last face shown, kept while turning face down */
    this._faceCard = undefined;
    this._flipping = false;
    this._dealing = false;
  }

  willUpdate(changed) {
    if (changed.has("card") && !this.noAnimation) {
      const prev = this._prevCard;
      this._prevCard = this.card;
      const isFace = (card) => Boolean(card) && card !== "??";
      if (prev === "??" && isFace(this.card)) {
        this._flipping = true;
      } else if (isFace(prev) && this.card === "??") {
        // Turning face down: the front keeps its face until it turns away.
        this._faceCard = prev;
        this._flipping = true;
      } else if (!prev && this.card) {
        this._dealing = true;
      }
    }
  }

  updated() {
    if (this._flipping) {
      const front = /** @type {HTMLElement|undefined} */ (
        this.querySelector(".card.front")
      );
      if (front) {
        const handler = () => {
          front.removeEventListener("transitionend", handler);
          this._flipping = false;
        };
        front.addEventListener("transitionend", handler);
      }
    }
    if (this._dealing) {
      const isFlipped = this.card && this.card !== "??";
      const face = /** @type {HTMLElement|undefined} */ (
        this.querySelector(isFlipped ? ".card.front" : ".card.back")
      );
      if (face) {
        const handler = () => {
          face.removeEventListener("animationend", handler);
          this._dealing = false;
        };
        face.addEventListener("animationend", handler);
      }
    }
  }

  _renderStatic() {
    if (this.card === "??") {
      return html`<span class="card back static"></span>`;
    }
    const [rank, suit] = splitFace(this.card);
    const color = suit === "*" ? "unknown" : SUIT_COLORS[suit];
    const classes = `card static ${color}${this.winning ? " winning" : ""}${this.undealt ? " undealt" : ""}`;
    return html`
      <span class="${classes}">
        <span class="rank">${renderRank(rank)}</span>
        <span class="suit">${renderSuit(suit)}</span>
      </span>
    `;
  }

  /**
   * @param {string|undefined} face - the card on the front; none while face down
   */
  _renderFront(face) {
    if (!face || face === "??") {
      return { frontClasses: "card front", frontContent: undefined };
    }
    const rank = face.slice(0, -1);
    const suit = face.slice(-1);
    const color = suit === "h" || suit === "d" ? "red" : "black";
    return {
      frontClasses: `card front ${color}${this.winning ? " winning" : ""}`,
      frontContent: html`
        <span class="rank">${RANK_DISPLAY[rank]}</span>
        <span class="suit">${SUIT_SYMBOLS[suit]}</span>
      `,
    };
  }

  render() {
    if (!this.card) {
      return html`<span class="card placeholder"></span>`;
    }

    if (this.noAnimation) {
      return this._renderStatic();
    }

    const isHidden = this.card === "??";
    const isFlipped = !isHidden;
    const wrapperClasses = `card-wrapper${isFlipped ? " flipped" : ""}${this._flipping ? " flipping" : ""}${this._dealing ? " dealing" : ""}`;

    const face = isHidden && this._flipping ? this._faceCard : this.card;
    const { frontClasses, frontContent } = this._renderFront(face);

    return html`
      <span class="${wrapperClasses}">
        <span class="card back"></span>
        <span class="${frontClasses}">${frontContent}</span>
      </span>
    `;
  }
}

customElements.define("phg-card", Card);
