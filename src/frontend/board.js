import { html, LitElement } from "lit";
import { formatAmount } from "./currency.js";
import { animatesLeaving } from "./leaving-cards.js";
import { findOwnSeat } from "./seat-utils.js";
import "./card.js";
import "./chips.js";

/**
 * @typedef {import('../backend/poker/hand-history/view.js').HistoryWinnerMessage} WinnerMessage Live results fit it too
 * @typedef {import('../backend/poker/deck.js').Card} Card
 * @typedef {Card | typeof import('../backend/poker/deck.js').HIDDEN} BoardCard
 * @typedef {{ cards: Card[], winnerMessage: WinnerMessage|undefined }} ShownHand
 * @typedef {Pick<import('../backend/poker/player-view.js').ViewHand, "pots"> & { phase: import('../backend/poker/player-view.js').ViewHand["phase"] | import('../backend/poker/hand-history/view.js').HistoryView["board"]["phase"] }} BoardHand
 */

/**
 * Whether an update took the finished hand off the board: its cards or its
 * result were there, and now neither is. A hand folded preflop leaves only
 * its result.
 * @param {ShownHand} before
 * @param {{ board?: { cards: Card[] }, winnerMessage?: WinnerMessage }} after
 */
function isHandCleared(before, after) {
  const hadHand = before.cards.length > 0 || Boolean(before.winnerMessage);
  const hasHand =
    Boolean(after.board?.cards.length) || Boolean(after.winnerMessage);
  return hadHand && !hasHand && animatesLeaving();
}

/**
 * A player without a name of their own is "You", which takes "win".
 * @param {string} playerName
 */
function announceWinner(playerName) {
  return `${playerName} ${playerName === "You" ? "win" : "wins"}!`;
}

class Board extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      board: { type: Object },
      hand: { type: Object },
      countdown: { type: Number },
      handNumber: { type: Number },
      winnerMessage: { type: Object },
      winningCards: { type: Array },
      noAnimation: { type: Boolean },
      displayBigBlind: { type: Number },
      tournament: { type: Object },
      seats: { type: Array },
    };
  }

  constructor() {
    super();
    /** @type {{ cards: Card[] }|undefined} */
    this.board = undefined;
    /** @type {BoardHand|undefined} */
    this.hand = undefined;
    /** @type {number|undefined} */
    this.countdown = undefined;
    this.handNumber = 0;
    /** @type {WinnerMessage|undefined} */
    this.winnerMessage = undefined;
    /** @type {Card[]|undefined} */
    this.winningCards = undefined;
    this.noAnimation = false;
    this.displayBigBlind = 0;
    /** @type {import('../backend/poker/player-view.js').TournamentView|undefined} */
    this.tournament = undefined;
    /** @type {import('../backend/poker/player-view.js').ViewSeat[]|undefined} Live tables only */
    this.seats = undefined;
    /** @type {ShownHand|undefined} The cleared hand, leaving */
    this._leaving = undefined;
  }

  /** @param {import('lit').PropertyValues<Board>} changed */
  willUpdate(changed) {
    if (!changed.has("board") || this.noAnimation) return;
    // Only the update that clears the hand starts it leaving; any later one
    // ends it, even if the animation never got to run.
    /** @type {ShownHand} */
    const before = {
      cards: changed.get("board")?.cards ?? [],
      winnerMessage: changed.has("winnerMessage")
        ? changed.get("winnerMessage")
        : this.winnerMessage,
    };
    this._leaving = isHandCleared(before, this) ? before : undefined;
  }

  /**
   * The view names the winner by the seat they still occupy.
   * @param {import('../backend/poker/seat-index.js').SeatIndex} winner
   */
  getTournamentWinnerName(winner) {
    const winnerSeat = /** @type {import('./seat.js').OccupiedSeatData} */ (
      this.seats?.[winner]
    );
    return winnerSeat.player.name ?? `Seat ${winner + 1}`;
  }

  renderTournamentWinner() {
    const winner = this.tournament?.winner;
    if (winner === undefined) return "";
    const winnerName = this.getTournamentWinnerName(winner);
    return html`
      <div class="tournament-winner-overlay">
        <div class="tournament-winner-title">Tournament Winner!</div>
        <div class="tournament-winner-name">${winnerName}</div>
      </div>
    `;
  }

  /** @param {BoardCard} card */
  isWinningCard(card) {
    return this.winningCards?.some((winning) => winning === card);
  }

  /** @param {BoardCard[]} cards */
  renderCommunityCards(cards) {
    return html`
      <div class="community-cards">
        ${cards.map(
          (card) =>
            html`<phg-card
              .card=${card}
              ?winning=${this.isWinningCard(card)}
              ?noAnimation=${this.noAnimation}
              size="large"
            ></phg-card>`,
        )}
      </div>
    `;
  }

  /** @param {WinnerMessage} winnerMessage */
  renderWinnerMessage(winnerMessage) {
    const { handRank, amount } = winnerMessage;
    return html`
      <div class="winner-message">
        <div class="winner-name">
          ${
            winnerMessage.isSplit
              ? "Split pot!"
              : announceWinner(winnerMessage.playerName)
          }
        </div>
        ${handRank ? html`<div class="winner-hand">${handRank}</div>` : ""}
        <div class="winner-amount">
          +${formatAmount(amount, this.displayBigBlind)}
        </div>
      </div>
    `;
  }

  hasTournamentWinner() {
    return this.tournament?.winner !== undefined;
  }

  hasCountdown() {
    return this.countdown !== undefined;
  }

  renderCountdownView() {
    return html`
      <div class="board-info">
        <div class="phase">Starting in...</div>
        <div class="countdown">${this.countdown}</div>
      </div>
    `;
  }

  renderBreakView() {
    return html`
      <div class="board-info">
        <div class="phase">On Break</div>
      </div>
    `;
  }

  renderCurrentHandRank() {
    const own = this.seats && findOwnSeat(this.seats);
    const currentPlayer = own && !own.seat.folded ? own.seat : undefined;
    return currentPlayer?.handRank
      ? html`<button
          type="button"
          class="current-hand-rank"
          title="Show hand rankings"
          @click=${() => {
            this.dispatchEvent(
              new CustomEvent("show-hand-rankings", { bubbles: true }),
            );
          }}
        >
          ${currentPlayer.handRank}
        </button>`
      : "";
  }

  renderPots() {
    const pots = this.hand?.pots ?? [];
    if (pots.length === 0) return "";
    return html`<div class="pots">
      ${pots.map((amount, index) =>
        amount > 0
          ? html`<div
              class="pot"
              title=${index === 0 ? "Main pot" : "Side pot"}
            >
              <phg-chips .amount=${amount}></phg-chips>
              ${formatAmount(amount, this.displayBigBlind)}
            </div>`
          : "",
      )}
    </div>`;
  }

  /** @param {WinnerMessage|undefined} winnerMessage */
  renderBoardHeader(winnerMessage) {
    if (this.hasTournamentWinner() || winnerMessage) return "";
    // Between hands the table is simply clear until the next deal.
    if (this.hand?.phase === "waiting" && this.handNumber > 0) return "";
    return html`<div class="phase">${this.hand?.phase ?? "Waiting"}</div>`;
  }

  /** @param {WinnerMessage|undefined} winnerMessage */
  renderBoardFooter(winnerMessage) {
    if (this.hasTournamentWinner()) return "";
    if (winnerMessage) return this.renderWinnerMessage(winnerMessage);
    return html`${this.renderCurrentHandRank()} ${this.renderPots()}`;
  }

  /**
   * Every view with community cards shares this template so Lit keeps the
   * card elements; recreating them would replay the deal animation.
   * @param {BoardCard[]} cards
   * @param {WinnerMessage|undefined} winnerMessage
   * @param {boolean} leaving - the hand is being cleared and fades out
   */
  renderBoardInfo(cards, winnerMessage, leaving) {
    return html`
      ${this.renderTournamentWinner()}
      <div
        class="board-info ${leaving ? "leaving" : ""}"
        @animationend=${(/** @type {AnimationEvent} */ event) => {
          if (event.animationName !== "leave-table") return;
          this._leaving = undefined;
          this.requestUpdate();
        }}
      >
        ${this.renderBoardHeader(winnerMessage)}
        ${this.renderCommunityCards(cards)}
        ${this.renderBoardFooter(winnerMessage)}
      </div>
    `;
  }

  render() {
    if (this._leaving) {
      // The cleared hand's cards turn face down before the board fades.
      const { cards, winnerMessage } = this._leaving;
      return this.renderBoardInfo(
        cards.map(() => /** @type {const} */ ("??")),
        winnerMessage,
        true,
      );
    }
    const showsCards = this.hasTournamentWinner() || this.winnerMessage;
    // The server counts down only before a table's first hand.
    if (this.hasCountdown()) return this.renderCountdownView();
    if (!showsCards && this.tournament?.onBreak) return this.renderBreakView();
    return this.renderBoardInfo(
      this.board?.cards ?? [],
      this.winnerMessage,
      false,
    );
  }
}

customElements.define("phg-board", Board);
