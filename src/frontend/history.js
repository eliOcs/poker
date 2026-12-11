import { html, LitElement } from "lit";
import { visualSeat } from "./table-layout.js";
import { formatCurrency } from "../shared/currency.js";
import { renderHistoryTimeline } from "./history-timeline.js";
import {
  getCurrentReplayStep,
  renderReplayControls,
  resetReplay,
  stopPlayback,
} from "./history-replay.js";
import { getHistoryPath } from "../shared/routes.js";
import { summarizeHand } from "../shared/hand-preview.js";
import { getHandMeta } from "../shared/page-meta.js";
import "./card.js";
import "./seat.js";
import "./board.js";

/**
 * @typedef {import('../backend/poker/hand-history/view.js').HandSummary} HandSummary
 * @typedef {History & {
 *   replay: import('../backend/poker/hand-history/replay.js').HandReplay,
 * }} ReplayingHistory
 * @typedef {ReplayingHistory & {
 *   gameId: string,
 *   hand: import('../backend/poker/hand-history/view.js').FilteredHand,
 *   handList: HandSummary[],
 * }} LoadedHistory
 */

const TIMELINE_MIN_HEIGHT = 120;
const TABLE_MIN_HEIGHT = 160;
const TIMELINE_KEYBOARD_STEP = 16;

/** @param {number} mainHeight */
function getTimelineHeightBounds(mainHeight) {
  const maxHeight = Math.max(0, mainHeight - TABLE_MIN_HEIGHT);
  const minHeight = Math.min(TIMELINE_MIN_HEIGHT, maxHeight);
  return { minHeight, maxHeight };
}

/**
 * @param {number} height
 * @param {number} mainHeight
 */
function clampTimelineHeight(height, mainHeight) {
  const { minHeight, maxHeight } = getTimelineHeightBounds(mainHeight);
  return Math.min(maxHeight, Math.max(minHeight, height));
}

export class History extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      gameId: { type: String },
      handNumber: { type: Number },
      hand: { type: Object },
      view: { type: Object },
      replay: { type: Object },
      handList: { type: Array },
      error: { type: String },
      playerId: { type: String },
      timelineHeight: { state: true },
      replayIndex: { state: true },
      isPlaying: { state: true },
    };
  }

  constructor() {
    super();
    /** @type {string|undefined} */
    this.gameId = undefined;
    /** @type {number|undefined} */
    this.handNumber = undefined;
    /** @type {import('../backend/poker/hand-history/view.js').FilteredHand|undefined} */
    this.hand = undefined;
    /** @type {import('../backend/poker/hand-history/view.js').HistoryView|undefined} */
    this.view = undefined;
    /** @type {import('../backend/poker/hand-history/replay.js').HandReplay|undefined} */
    this.replay = undefined;
    /** @type {HandSummary[]|undefined} */
    this.handList = undefined;
    /** @type {string|undefined} */
    this.error = undefined;
    /** @type {string|undefined} */
    this.playerId = undefined;
    /** @type {number|undefined} */
    this.timelineHeight = undefined;
    this.replayIndex = 0;
    this.isPlaying = false;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    this.replayTimer = undefined;
    /** @type {number|undefined} */
    this.touchStartX = undefined;
    /** @type {number|undefined} */
    this.timelineResizeStartY = undefined;
    /** @type {number|undefined} */
    this.timelineResizeStartHeight = undefined;
    this.boundHandleKeydown = this.handleKeydown.bind(this);
    this.boundHandleTouchStart = this.handleTouchStart.bind(this);
    this.boundHandleTouchEnd = this.handleTouchEnd.bind(this);
    this.boundHandleTimelineResize = this.handleTimelineResize.bind(this);
    this.boundStopTimelineResize = this.stopTimelineResize.bind(this);
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener("keydown", this.boundHandleKeydown);
    this.addEventListener("touchstart", this.boundHandleTouchStart);
    this.addEventListener("touchend", this.boundHandleTouchEnd);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.boundHandleKeydown);
    this.removeEventListener("touchstart", this.boundHandleTouchStart);
    this.removeEventListener("touchend", this.boundHandleTouchEnd);
    this.stopTimelineResize();
    stopPlayback(this);
  }

  /** @returns {this is LoadedHistory} */
  isLoaded() {
    return (
      this.gameId !== undefined &&
      this.hand !== undefined &&
      this.replay !== undefined &&
      this.handList !== undefined
    );
  }

  /** @param {import('lit').PropertyValues<History>} changedProperties */
  willUpdate(changedProperties) {
    if (changedProperties.has("handNumber")) stopPlayback(this);
    if (changedProperties.has("view")) titleTabAfterHand(this);
    if (changedProperties.has("replay") && this.hasReplay()) {
      resetReplay(this);
    }
  }

  /** @returns {this is ReplayingHistory} */
  hasReplay() {
    return this.replay !== undefined;
  }

  /** @param {KeyboardEvent} e */
  handleKeydown(e) {
    if (e.key === "ArrowLeft") {
      this.navigatePrev();
    } else if (e.key === "ArrowRight") {
      this.navigateNext();
    } else if (e.key === "Escape") {
      this.goBack();
    }
  }

  /** @param {TouchEvent} e */
  handleTouchStart(e) {
    if (this.isTimelineResizeEvent(e)) return;
    // A touchstart always has the touch that started it.
    this.touchStartX = /** @type {Touch} */ (e.touches[0]).clientX;
  }

  /** @param {TouchEvent} e */
  handleTouchEnd(e) {
    if (this.isTimelineResizeEvent(e)) return;
    if (this.touchStartX === undefined) return;

    // A touchend always has the touch that ended it.
    const touchEndX = /** @type {Touch} */ (e.changedTouches[0]).clientX;
    const diff = this.touchStartX - touchEndX;
    const threshold = 50; // Minimum swipe distance

    if (Math.abs(diff) > threshold) {
      if (diff > 0) {
        // Swiped left -> next hand
        this.navigateNext();
      } else {
        // Swiped right -> previous hand
        this.navigatePrev();
      }
    }

    this.touchStartX = undefined;
  }

  /** @param {Event} event */
  isTimelineResizeEvent(event) {
    return event
      .composedPath()
      .some(
        (target) =>
          target instanceof Element &&
          target.classList.contains("timeline-resize-handle"),
      );
  }

  /** @param {PointerEvent} event */
  handleTimelineResizeStart(event) {
    const timeline = this.renderRoot.querySelector(".timeline-panel");
    if (!timeline) return;

    event.preventDefault();
    this.touchStartX = undefined;
    this.timelineResizeStartY = event.clientY;
    this.timelineResizeStartHeight = timeline.getBoundingClientRect().height;
    window.addEventListener("pointermove", this.boundHandleTimelineResize);
    window.addEventListener("pointerup", this.boundStopTimelineResize);
    window.addEventListener("pointercancel", this.boundStopTimelineResize);
    window.addEventListener("blur", this.boundStopTimelineResize);
  }

  /**
   * Listens only between a resize's start, which records where it began, and
   * its stop.
   * @param {PointerEvent} event
   */
  handleTimelineResize(event) {
    const main = this.renderRoot.querySelector(".main");
    if (!main) return;

    const startHeight = /** @type {number} */ (this.timelineResizeStartHeight);
    const startY = /** @type {number} */ (this.timelineResizeStartY);
    const height = startHeight - (event.clientY - startY);
    this.timelineHeight = clampTimelineHeight(
      height,
      main.getBoundingClientRect().height,
    );
  }

  /** @param {KeyboardEvent} event */
  handleTimelineResizeKeydown(event) {
    const direction =
      event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
    if (!direction) return;

    const timeline = this.renderRoot.querySelector(".timeline-panel");
    const main = this.renderRoot.querySelector(".main");
    if (!timeline || !main) return;

    event.preventDefault();
    this.timelineHeight = clampTimelineHeight(
      timeline.getBoundingClientRect().height +
        direction * TIMELINE_KEYBOARD_STEP,
      main.getBoundingClientRect().height,
    );
  }

  stopTimelineResize() {
    this.timelineResizeStartY = undefined;
    this.timelineResizeStartHeight = undefined;
    window.removeEventListener("pointermove", this.boundHandleTimelineResize);
    window.removeEventListener("pointerup", this.boundStopTimelineResize);
    window.removeEventListener("pointercancel", this.boundStopTimelineResize);
    window.removeEventListener("blur", this.boundStopTimelineResize);
  }

  /** @param {number} handNumber */
  navigateTo(handNumber) {
    this.dispatchEvent(
      new CustomEvent("hand-select", {
        detail: { handNumber },
        bubbles: true,
      }),
    );
  }

  navigatePrev() {
    const previous = this.getNeighborHand(-1);
    if (previous) this.navigateTo(previous.hand_number);
  }

  navigateNext() {
    const next = this.getNeighborHand(1);
    if (next) this.navigateTo(next.hand_number);
  }

  /**
   * The hand before or after the current one; from an unlisted hand, only
   * the first hand comes next.
   * @param {-1 | 1} offset
   */
  getNeighborHand(offset) {
    if (!this.handList) return undefined;
    const currentIndex = this.handList.findIndex(
      (h) => h.hand_number === this.handNumber,
    );
    return this.handList[currentIndex + offset];
  }

  goBack() {
    // Emit close event for embedded mode (inside phg-game)
    this.dispatchEvent(
      new CustomEvent("close", {
        bubbles: true,
      }),
    );
    // Go back in browser history for standalone mode (direct URL access)
    window.history.back();
  }

  /** @param {string} playerId */
  getPlayerName(playerId) {
    const player = this.hand?.players.find((p) => p.id === playerId);
    if (!player) return "Seat ?";
    return player.name ?? `Seat ${player.seat + 1}`;
  }

  getCurrentHandSummary() {
    return this.handList?.find((h) => h.hand_number === this.handNumber);
  }

  /**
   * @param {string} gameId
   * @param {string} label
   * @param {string} title
   * @param {number|undefined} handNumber
   */
  renderHandNavLink(gameId, label, title, handNumber) {
    if (handNumber === undefined) {
      return html`<button type="button" class="nav-btn" disabled title=${title}>
        ${label}
      </button>`;
    }
    return html`<a
      class="nav-btn"
      href=${getHistoryPath(gameId, handNumber)}
      data-app-history="replace"
      title=${title}
    >
      ${label}
    </a>`;
  }

  /** @param {HandSummary} summary */
  renderHandSummaryCards(summary) {
    // Show player's hole cards if dealt, otherwise winner's hole cards
    const cards = summary.was_dealt
      ? summary.hole_cards
      : summary.winner_hole_cards;
    return cards.map(
      (card) =>
        html`<phg-card .card=${card} noAnimation size="medium"></phg-card>`,
    );
  }

  /** @param {HandSummary} summary */
  renderHandSummaryResult(summary) {
    if (summary.was_dealt) {
      // Player was dealt - show net result
      const netClass =
        summary.net_result > 0
          ? "positive"
          : summary.net_result < 0
            ? "negative"
            : "neutral";
      const prefix = summary.net_result > 0 ? "+" : "";
      return html`<span class="nav-net ${netClass}"
        >${prefix}${formatCurrency(summary.net_result)}</span
      >`;
    } else {
      // Spectating - show pot size in gold
      return html`<span class="nav-net neutral"
        >${formatCurrency(summary.pot)}</span
      >`;
    }
  }

  /** @param {LoadedHistory} history */
  renderNavBar(history) {
    const summary = this.getCurrentHandSummary();
    if (!summary) return "";

    const prevHandNumber = this.getNeighborHand(-1)?.hand_number;
    const nextHandNumber = this.getNeighborHand(1)?.hand_number;

    return html`
      <div class="nav-bar">
        <button
          type="button"
          class="nav-btn"
          @click=${this.goBack}
          title="Back to game"
        >
          ✕
        </button>
        ${this.renderHandNavLink(history.gameId, "←", "Previous hand", prevHandNumber)}
        <div class="nav-info">
          <span class="nav-number">#${summary.hand_number}</span>
          <div class="nav-cards">${this.renderHandSummaryCards(summary)}</div>
          ${this.renderHandSummaryResult(summary)}
        </div>
        ${this.renderHandNavLink(history.gameId, "→", "Next hand", nextHandNumber)}
      </div>
    `;
  }

  /** @param {LoadedHistory} history */
  renderTableState(history) {
    const view = getCurrentReplayStep(history).view;

    const hand = {
      totalPot: view.pot,
      collectedPot: view.pot,
      collectingBets: false,
      phase: view.board.phase,
    };

    const tableSize = view.seats.length;

    return html`
      <phg-table-layout class="table-state">
        <div class="table-surface">
          <phg-board
            .board=${view.board}
            .hand=${hand}
            .winnerMessage=${view.winnerMessage}
            .winningCards=${view.winningCards}
            noAnimation
          ></phg-board>
          <div id="seats" data-table-size="${tableSize}">
            ${view.seats.map((seat, index) => {
              if (seat.empty) return html``;
              const isButton = index === view.button;

              return html`
                <phg-seat
                  data-seat="${index}"
                  data-slot="${visualSeat(index, view.seats)}"
                  data-table-size="${tableSize}"
                  .seat=${seat}
                  .seatNumber=${index}
                  .isButton=${isButton}
                  noAnimation
                ></phg-seat>
              `;
            })}
          </div>
        </div>
      </phg-table-layout>
    `;
  }

  /** @param {LoadedHistory} history */
  renderTimeline(history) {
    const { minHeight: ariaMinHeight, maxHeight: ariaMaxHeight } =
      getTimelineHeightBounds(this.clientHeight);
    return renderHistoryTimeline(history, {
      minHeight: ariaMinHeight,
      maxHeight: ariaMaxHeight,
      height: Math.round(
        Math.min(
          ariaMaxHeight,
          Math.max(ariaMinHeight, this.timelineHeight ?? 220),
        ),
      ),
    });
  }

  /** @param {HandSummary} item */
  renderHandListResult(item) {
    if (item.was_dealt) {
      // Player was dealt - show net result
      const netClass =
        item.net_result > 0
          ? "positive"
          : item.net_result < 0
            ? "negative"
            : "neutral";
      const prefix = item.net_result > 0 ? "+" : "";
      return html`<span class="hand-net ${netClass}"
        >${prefix}${formatCurrency(item.net_result)}</span
      >`;
    } else {
      // Spectating - show pot size in gold
      return html`<span class="hand-net neutral"
        >${formatCurrency(item.pot)}</span
      >`;
    }
  }

  /** @param {LoadedHistory} history */
  renderSidebar(history) {
    return html`
      <div class="sidebar">
        <div class="sidebar-header">
          <button
            type="button"
            class="sidebar-back"
            @click=${this.goBack}
            title="Back to game"
          >
            ✕
          </button>
          <span>Hands (${history.handList.length})</span>
        </div>
        <ul class="hand-list">
          ${[...history.handList].reverse().map((item) => {
            const isActive = item.hand_number === this.handNumber;
            const isWinner = item.is_winner;
            // Show player's hole cards if dealt, otherwise winner's hole cards
            const cards = item.was_dealt
              ? item.hole_cards
              : item.winner_hole_cards;

            return html`
              <li>
                <a
                  class="hand-item ${isActive ? "active" : ""} ${
                    isWinner ? "winner" : ""
                  }"
                  href=${getHistoryPath(history.gameId, item.hand_number)}
                  data-app-history="replace"
                >
                  <span class="hand-number">#${item.hand_number}</span>
                  <div class="hand-cards">
                    ${cards.map(
                      (card) =>
                        html`<phg-card
                          .card=${card}
                          noAnimation
                          size="medium"
                        ></phg-card>`,
                    )}
                  </div>
                  ${this.renderHandListResult(item)}
                </a>
              </li>
            `;
          })}
        </ul>
      </div>
    `;
  }

  render() {
    if (this.error) {
      return html`
        <div class="error">
          ${this.error}
          <a
            class="back-link"
            href="/"
            @click=${(/** @type {MouseEvent} */ e) => {
              e.preventDefault();
              this.goBack();
            }}
          >
            Back to game
          </a>
        </div>
      `;
    }

    // History data has not arrived yet.
    if (!this.handList) {
      return html``;
    }

    if (this.handList.length === 0) {
      return html`
        <div class="empty">
          No hands recorded yet
          <a
            class="back-link"
            href="/"
            @click=${(/** @type {MouseEvent} */ e) => {
              e.preventDefault();
              this.goBack();
            }}
          >
            Back to game
          </a>
        </div>
      `;
    }

    // Waiting for selected hand details; avoid replacing UI with a loading screen.
    if (!this.isLoaded()) {
      return html``;
    }

    return html`
      <div class="container">
        ${this.renderNavBar(this)}
        <div class="main">
          <div class="table-area">
            ${this.renderTableState(this)} ${renderReplayControls(this)}
            ${this.renderTimeline(this)}
          </div>
          ${this.renderSidebar(this)}
        </div>
      </div>
    `;
  }
}

/**
 * Names the hand's winner in the browser tab, as its link preview does.
 * @param {History} history
 */
function titleTabAfterHand({ view, gameId, handNumber }) {
  if (!view) return;
  // A view only loads for a numbered hand of a table.
  const hand = summarizeHand(
    view,
    /** @type {string} */ (gameId),
    /** @type {number} */ (handNumber),
  );
  document.title = getHandMeta(hand).title;
}

customElements.define("phg-history", History);
