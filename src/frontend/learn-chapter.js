import { html, LitElement, nothing } from "lit";
import { getDisplayBigBlind } from "./currency.js";
import { visualSeat } from "./table-layout.js";
import { findOwnSeat, findWinningCards } from "./seat-utils.js";
import { renderModal } from "./modal.js";
import "./board.js";
import "./hand-rankings-panel.js";
import "./card.js";
import "./seat.js";
import "./action-panel.js";

/**
 * @typedef {import('../shared/learn-chapters.js').LearnChapter} Chapter
 * @typedef {import('../backend/learn-chapter.js').StepView} StepView
 * @typedef {import('../backend/learn-chapter.js').AnswerResult} AnswerResult
 * @typedef {import('../backend/learn-chapter.js').StepAnswerType} StepAnswer
 * @typedef {import('../backend/poker/player-view.js').PlayerView} PlayerView
 * @typedef {import('../backend/poker/deck.js').Card} Card
 * @typedef {import('../backend/game-routes.js').UserResponse} User
 */

/** How long each player's turn shows before the next one. */
const TURN_MS = 900;

/**
 * A coach's line marks each new term with **double asterisks**.
 * @param {string} line
 */
function renderLine(line) {
  return line
    .split("**")
    .map((part, index) => (index % 2 ? html`<strong>${part}</strong>` : part));
}

/**
 * One chapter of the basics: a scripted hand at a real table against
 * Charon, who explains each moment in a speech bubble while the learner
 * takes the actions he teaches.
 */
export class LearnChapter extends LitElement {
  static properties = {
    chapter: { type: Object },
    user: { type: Object },
    step: { state: true },
    correction: { state: true },
    finished: { state: true },
    busy: { state: true },
    error: { state: true },
    playing: { state: true },
    picked: { state: true },
    showRankings: { state: true },
  };

  constructor() {
    super();
    /** @type {Chapter | undefined} */
    this.chapter = undefined;
    /** @type {User | undefined} */
    this.user = undefined;
    /** @type {StepView | undefined} */
    this.step = undefined;
    /** @type {string | undefined} */
    this.correction = undefined;
    this.finished = false;
    this.busy = false;
    this.error = "";
    /**
     * The table as another player is about to act, on the way to the next step.
     * @type {PlayerView | undefined}
     */
    this.playing = undefined;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.turnTimer = undefined;
    /** @type {Card[]} The cards picked for the best hand so far. */
    this.picked = [];
    this.showRankings = false;
  }

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.start();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.turnTimer);
  }

  get stepsPath() {
    const { slug } = /** @type {Chapter} */ (this.chapter);
    return `/api/learn/chapters/${slug}/steps`;
  }

  /**
   * @param {string} path
   * @param {RequestInit} [init]
   */
  async request(path, init) {
    this.busy = true;
    this.error = "";
    const response = await fetch(path, init).catch(() => Response.error());
    const body = response.ok ? await response.json() : undefined;
    this.busy = false;
    if (!body) this.error = "Could not reach the lesson. Please try again.";
    return body;
  }

  async start() {
    /** @type {StepView | undefined} */
    const step = await this.request(`${this.stepsPath}/0`);
    if (step) this.step = step;
  }

  /** @param {StepAnswer} answer */
  async answer(answer) {
    const { index } = /** @type {StepView} */ (this.step);
    /** @type {AnswerResult | undefined} */
    const result = await this.request(`${this.stepsPath}/${index}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(answer),
    });
    if (!result) return;
    if (!result.correct) {
      this.correction = result.line;
      return;
    }
    this.correction = undefined;
    if ("finished" in result) this.finished = true;
    else this.watchTurnsUpTo(result.next);
  }

  /**
   * Shows the others act one at a time, under the coach's last line, so
   * the learner sees what happened before it is explained.
   * @param {StepView} next
   */
  watchTurnsUpTo(next) {
    const turns = [...next.lead];
    const showNextTurn = () => {
      this.playing = turns.shift();
      if (this.playing) this.turnTimer = setTimeout(showNextTurn, TURN_MS);
      else {
        this.step = next;
        this.picked = [];
      }
    };
    showNextTurn();
  }

  /** What Charon points at: nothing while others act or once it is over. */
  get coachFocus() {
    return this.finished || this.playing ? undefined : this.step?.focus;
  }

  willUpdate() {
    if (this.coachFocus) this.dataset.focus = this.coachFocus.target;
    else delete this.dataset.focus;
  }

  get displayBigBlind() {
    return getDisplayBigBlind(
      this.user?.settings,
      this.step?.view.blinds.big,
      true,
    );
  }

  /** Whether Charon is waiting to hear who wins the showdown. */
  get picksWinner() {
    return this.step?.kind === "winner" && !this.playing && !this.finished;
  }

  /** Whether Charon is waiting for the five cards of the learner's best hand. */
  get picksCards() {
    return this.step?.kind === "bestHand" && !this.playing && !this.finished;
  }

  /**
   * Picks a card, or puts it back; a sixth card waits for one to go back.
   * @param {Card} card
   */
  toggleCard(card) {
    if (this.picked.includes(card)) {
      this.picked = this.picked.filter((picked) => picked !== card);
    } else if (this.picked.length < 5) this.picked = [...this.picked, card];
  }

  /**
   * Opens the hand rankings from the hand's name under the board, as at a
   * live table, which is also what a rankings step waits for.
   */
  openRankings() {
    this.showRankings = true;
    const waiting = this.step?.kind === "rankings" && !this.playing;
    if (waiting && !this.busy) void this.answer({ action: "openRankings" });
  }

  /** @param {PlayerView} view */
  renderRankings(view) {
    if (!this.showRankings) return "";
    const own = /** @type {NonNullable<ReturnType<typeof findOwnSeat>>} */ (
      findOwnSeat(view.seats)
    );
    return renderModal(
      "Hand Rankings",
      () => {
        this.showRankings = false;
      },
      html`<phg-hand-rankings-panel
        .handName=${own.seat.handName}
      ></phg-hand-rankings-panel>`,
    );
  }

  /** @param {number | "split"} winner */
  pickWinner(winner) {
    if (!this.busy) void this.answer({ action: "pickWinner", winner });
  }

  /**
   * A seat answers Charon's question while it has a hand to compare.
   * @param {PlayerView["seats"][number]} seat
   */
  canPick(seat) {
    return this.picksWinner && !seat.empty && !seat.folded;
  }

  /**
   * @param {number} index
   * @param {boolean} pickable
   */
  seatClass(index, pickable) {
    const focus = this.coachFocus;
    if (focus?.target === "seat" && focus.seat === index) return "learn-focus";
    return pickable ? "learn-pick" : "";
  }

  /**
   * @param {KeyboardEvent} event
   * @param {number} index
   */
  pickWinnerByKey(event, index) {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    this.pickWinner(index);
  }

  /**
   * @param {PlayerView} view
   * @param {number} index
   */
  renderSeat(view, index) {
    const seat = /** @type {PlayerView["seats"][number]} */ (view.seats[index]);
    const pickable = this.canPick(seat);
    const own = findOwnSeat(view.seats);
    const shown =
      this.picksCards && index === own?.index
        ? { ...seat, winningCards: this.picked }
        : seat;
    return html`<phg-seat
      class=${this.seatClass(index, pickable)}
      role=${pickable ? "button" : nothing}
      tabindex=${pickable ? 0 : nothing}
      @click=${() => {
        if (this.canPick(seat)) this.pickWinner(index);
      }}
      @keydown=${(/** @type {KeyboardEvent} */ event) => {
        if (this.canPick(seat)) this.pickWinnerByKey(event, index);
      }}
      data-seat=${index}
      data-slot=${visualSeat(index, view.seats)}
      data-table-size=${view.seats.length}
      .seat=${shown}
      .avatar=${index === own?.index ? this.user?.settings.avatar : undefined}
      .displayBigBlind=${this.displayBigBlind}
      .seatNumber=${index}
      .isButton=${view.button === index}
    ></phg-seat>`;
  }

  /** @param {PlayerView} view */
  renderTable(view) {
    return html`<phg-table-layout>
      <div class="table-surface">
        <phg-board
          .board=${view.board}
          .hand=${view.hand}
          .handNumber=${view.handNumber}
          .winnerMessage=${view.winnerMessage}
          .winningCards=${this.picksCards ? this.picked : findWinningCards(view.seats)}
          .seats=${view.seats}
          .displayBigBlind=${this.displayBigBlind}
          @show-hand-rankings=${() => {
            this.openRankings();
          }}
        ></phg-board>
        <div id="seats" data-table-size=${view.seats.length}>
          ${view.seats.map((_, index) => this.renderSeat(view, index))}
        </div>
      </div>
    </phg-table-layout>`;
  }

  /**
   * The learner's seven cards, to pick five from, mirrored on the table.
   * @param {StepView} step
   */
  renderCardPicker(step) {
    const own = /** @type {NonNullable<ReturnType<typeof findOwnSeat>>} */ (
      findOwnSeat(step.view.seats)
    );
    const cards = /** @type {Card[]} */ ([
      ...own.seat.cards,
      ...step.view.board.cards,
    ]);
    return html`<section class="table-action-panel">
      <div class="pick-cards" role="group" aria-label="Your seven cards">
        ${cards.map(
          (card) =>
            html`<button
              class="pick-card"
              aria-pressed=${this.picked.includes(card)}
              @click=${() => {
                this.toggleCard(card);
              }}
            >
              <phg-card
                .card=${card}
                ?winning=${this.picked.includes(card)}
                noAnimation
              ></phg-card>
            </button>`,
        )}
      </div>
      <button
        class="button button--primary"
        ?disabled=${this.busy || this.picked.length < 5}
        @click=${() => {
          void this.answer({ action: "pickCards", cards: this.picked });
        }}
      >
        Confirm
      </button>
    </section>`;
  }

  renderSplitPot() {
    return html`<section class="table-action-panel">
      <button
        class="button"
        ?disabled=${this.busy}
        @click=${() => {
          this.pickWinner("split");
        }}
      >
        Split pot
      </button>
    </section>`;
  }

  /** @param {StepView} step */
  renderNext(step) {
    return html`<section class="table-action-panel">
      <button
        class="button button--primary"
        ?disabled=${this.busy || this.playing}
        @click=${() => this.answer({ action: "next" })}
      >
        ${step.index === step.count - 1 ? "Finish" : "Next"}
      </button>
    </section>`;
  }

  /** @param {StepView} step */
  renderActionPanel(step) {
    const own = /** @type {NonNullable<ReturnType<typeof findOwnSeat>>} */ (
      findOwnSeat(step.view.seats)
    );
    const focus = this.coachFocus;
    return html`<phg-action-panel
      data-focus=${focus?.target === "action" ? focus.action : ""}
      .actions=${own.seat.actions}
      .seatIndex=${own.index}
      .smallBlind=${step.view.blinds.small}
      .bigBlind=${step.view.blinds.big}
      .displayBigBlind=${this.displayBigBlind}
      .totalPot=${step.view.hand.totalPot}
      .phase=${step.view.hand.phase}
      .currentBet=${step.view.hand.currentBet}
      .myBet=${own.seat.bet}
      .actionPending=${this.busy}
      @game-action=${(/** @type {CustomEvent<StepAnswer>} */ event) => {
        event.stopPropagation();
        this.answer(event.detail);
      }}
    ></phg-action-panel>`;
  }

  /** @param {StepView} step */
  renderControls(step) {
    if (this.finished) {
      return html`<section class="table-action-panel">
        <a class="button button--primary" href="/learn">Back to Learn</a>
      </section>`;
    }
    if (this.picksCards) return this.renderCardPicker(step);
    if (this.picksWinner) return this.renderSplitPot();
    if (this.playing || step.kind === "say") return this.renderNext(step);
    if (step.kind === "act") return this.renderActionPanel(step);
    // A rankings step moves on from the hand's name under the board.
    return html`<section class="table-action-panel"></section>`;
  }

  renderError() {
    return this.error ? html`<p role="alert">${this.error}</p>` : "";
  }

  render() {
    const step = this.step;
    if (!step) {
      return html`<section class="table-action-panel" aria-busy=${this.busy}>
        ${this.renderError()}
        ${
          this.busy
            ? html`<p role="status">Dealing the cards…</p>`
            : html`<button class="button" @click=${() => this.start()}>
                Try again
              </button>`
        }
      </section>`;
    }
    const line = this.finished
      ? "Well played! You finished the chapter."
      : (this.correction ?? step.line);
    return html`<div class="learn-coach" aria-live="polite">
        <p class="speech-bubble">${renderLine(line)}</p>
      </div>
      ${this.renderTable(this.playing ?? step.view)} ${this.renderError()}
      ${this.renderControls(step)} ${this.renderRankings(step.view)}`;
  }
}

customElements.define("phg-learn-chapter", LearnChapter);
