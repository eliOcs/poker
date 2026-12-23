import { html, LitElement, nothing } from "lit";
import { formatAmount } from "./currency.js";
import { ICONS } from "./icons.js";
import {
  formatPosition,
  formatHandResult,
  getResultClass,
  getHoleCardState,
} from "./seat-utils.js";
import { getLeavingCards } from "./leaving-cards.js";
import "./card.js";
import "./chips.js";
import "./avatar.js";

/**
 * @typedef {import('../backend/poker/types.js').Cents} Cents
 * @typedef {import('../backend/poker/deck.js').Card} Card
 * @typedef {Card | typeof import('../backend/poker/deck.js').HIDDEN} SeatCard
 */

/**
 * What a seat displays about its player, common to live tables
 * (`ViewSeat`), hand history (`HistoryViewSeat`) and lessons (`LearnSeat`).
 * @typedef {object} OccupiedSeatBase
 * @property {false} empty
 * @property {{ id?: string, name?: string, avatarRevision?: string, bot?: true }} player
 * @property {Cents} stack
 * @property {Cents} [bet]
 * @property {SeatCard[]} cards
 * @property {boolean} folded
 * @property {boolean} allIn
 * @property {boolean} sittingOut
 * @property {boolean} disconnected
 * @property {boolean} isActing
 * @property {import('../backend/poker/seat.js').LastAction | import('../backend/poker/hand-history/view.js').HistoryLastAction} [lastAction]
 * @property {Cents} [handResult]
 * @property {boolean} [isWinner]
 * @property {string} [handRank]
 * @property {Card[]} [winningCards]
 * @property {number} [bustedPosition]
 */

/**
 * Hand history shows how the hand ended for a seat.
 * @typedef {{ netResult: Cents, endingStack: Cents } | { netResult?: undefined, endingStack?: undefined }} SeatOutcome
 */

/**
 * Only the viewer's own seat offers the show-or-muck choice; active bot seats
 * with recorded actions can open their expected range.
 * @typedef {{ isCurrentPlayer: boolean, cardChoice?: undefined, canInspectRange?: true } | { isCurrentPlayer: true, cardChoice?: import('../backend/poker/player-view.js').CardChoiceView, canInspectRange?: undefined }} SeatOwner
 */

/**
 * @typedef {OccupiedSeatBase & SeatOutcome & SeatOwner} OccupiedSeatData
 * @typedef {{ empty: true } | OccupiedSeatData} SeatData
 */

/**
 * A seat from any view the table renders. Render helpers take `SeatData`, so
 * a backend seat that stops fitting it fails to compile where it is passed.
 * @typedef {import('../backend/poker/player-view.js').ViewSeat | import('../backend/poker/hand-history/view.js').HistoryViewSeat | import('../backend/learn-types.js').LearnSeat} RenderedSeat
 */

/**
 * @param {RenderedSeat|undefined} seat
 * @returns {SeatCard[]|undefined}
 */
function cardsOf(seat) {
  return seat?.empty === false ? seat.cards : undefined;
}

/** @param {SeatData|undefined} seat */
function cardChoiceOf(seat) {
  return seat?.empty === false ? seat.cardChoice : undefined;
}

/**
 * The hand rank takes the status line: the seat panel fits three lines.
 * @param {OccupiedSeatData} seat
 */
function showsHandRank(seat) {
  return Boolean(
    seat.handRank &&
    !seat.isCurrentPlayer &&
    !seat.lastAction &&
    seat.netResult === undefined,
  );
}

/** @param {number|undefined} frame */
function cancelFrame(frame) {
  if (frame !== undefined) cancelAnimationFrame(frame);
}

/** @typedef {(seat: OccupiedSeatData) => boolean} SeatClassCondition */

// Hole cards arrive one at a time around the table.
const DEAL_STEP_MS = 60;

class Seat extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      seat: { type: Object },
      avatar: { type: Object },
      seatNumber: { type: Number },
      deal: { type: Object },
      isButton: { type: Boolean },
      clockRemaining: { type: Number },
      hideBet: { type: Boolean },
      settingsEnabled: { type: Boolean },
      noAnimation: { type: Boolean },
      displayBigBlind: { type: Number },
    };
  }

  constructor() {
    super();
    /** @type {RenderedSeat|undefined} */
    this.seat = undefined;
    /** @type {import('../shared/avatar.js').AvatarConfiguration|undefined} */
    this.avatar = undefined;
    this.seatNumber = 0;
    /** @type {{ turn: number, players: number }|undefined} */
    this.deal = undefined;
    this.isButton = false;
    this.noAnimation = false;
    this.displayBigBlind = 0;
    /** @type {number|undefined} Seconds left on a called clock */
    this.clockRemaining = undefined;
    this.hideBet = false;
    this.settingsEnabled = true;
    /** @type {SeatCard[]|undefined} Cards leaving as the hand is cleared */
    this._leavingCards = undefined;
    /** Counts the hands whose cards have left; each gets new card elements */
    this._cardSet = 0;
    /** @type {string|undefined} */
    this._activeEmote = undefined;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    this._emoteTimer = undefined;
    /** @type {number|undefined} */
    this._emoteFrame = undefined;
    /** @type {string|undefined} */
    this._activeChat = undefined;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    this._chatTimer = undefined;
    /** @type {number|undefined} */
    this._chatFrame = undefined;
    this._talking = false;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    this._talkingTimer = undefined;
    this._handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") this._clearBubbles();
    };
  }

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("visibilitychange", this._handleVisibilityChange);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener(
      "visibilitychange",
      this._handleVisibilityChange,
    );
    this._clearBubbles();
  }

  /** @type {[string, SeatClassCondition][]} */
  static _seatClassStates = [
    ["acting", (s) => s.isActing],
    ["folded", (s) => s.folded],
    ["all-in", (s) => s.allIn],
    ["sitting-out", (s) => s.sittingOut && s.bustedPosition === undefined],
    ["busted", (s) => s.bustedPosition !== undefined],
    ["disconnected", (s) => s.disconnected],
    ["current-player", (s) => s.isCurrentPlayer],
    [
      "winner",
      (s) => Boolean(s.isWinner) || (s.netResult ?? s.handResult ?? 0) > 0,
    ],
  ];

  /** @param {import('lit').PropertyValues<Seat>} changedProperties */
  willUpdate(changedProperties) {
    if (!changedProperties.has("seat") || this.noAnimation) return;
    // Only the update that clears the cards starts them leaving; any later
    // one ends it, even if the animation never got to run.
    const wasLeaving = Boolean(this._leavingCards);
    this._leavingCards = getLeavingCards(
      cardsOf(changedProperties.get("seat")),
      cardsOf(this.seat),
    );
    if (wasLeaving && !this._leavingCards) this._cardSet++;
  }

  /** @param {import('lit').PropertyValues<Seat>} changedProperties */
  updated(changedProperties) {
    if (
      !changedProperties.has("seat") &&
      !changedProperties.has("settingsEnabled")
    )
      return;
    const seat = this.seat?.empty === false ? this.seat : undefined;
    this.classList.toggle("empty", !seat);
    for (const [cls, condition] of Seat._seatClassStates) {
      this.classList.toggle(cls, seat !== undefined && condition(seat));
    }
  }

  _clearBubbles() {
    clearTimeout(this._emoteTimer);
    clearTimeout(this._chatTimer);
    clearTimeout(this._talkingTimer);
    this._talking = false;
    cancelFrame(this._emoteFrame);
    cancelFrame(this._chatFrame);
    this._activeEmote = undefined;
    this._activeChat = undefined;
    this.requestUpdate();
  }

  /**
   * @param {string} value
   * @param {"emote" | "chat"} kind
   */
  _showBubble(value, kind) {
    if (document.visibilityState === "hidden" || !this.isConnected) return;
    const timerKey = kind === "emote" ? "_emoteTimer" : "_chatTimer";
    const frameKey = kind === "emote" ? "_emoteFrame" : "_chatFrame";
    const stateKey = kind === "emote" ? "_activeEmote" : "_activeChat";
    const text = value.trim();
    if (!text) return;
    clearTimeout(this[timerKey]);
    cancelFrame(this[frameKey]);
    this[stateKey] = undefined;
    this.requestUpdate();
    this[frameKey] = requestAnimationFrame(() => {
      this[frameKey] = undefined;
      if (document.visibilityState === "hidden" || !this.isConnected) return;
      this[stateKey] = text;
      this.requestUpdate();
      this[timerKey] = setTimeout(() => {
        this[stateKey] = undefined;
        this.requestUpdate();
      }, 3000);
    });
  }

  /** @param {string} emoji */
  showEmote(emoji) {
    this._showBubble(emoji, "emote");
  }
  /** @param {string} message */
  showChat(message) {
    this._showBubble(message, "chat");
  }

  /**
   * Shows the player talking while their voice clip plays.
   * @param {number} delay - seconds until it starts
   * @param {number} duration - seconds it plays for
   */
  showTalking(delay, duration) {
    clearTimeout(this._talkingTimer);
    this._talkingTimer = setTimeout(() => {
      this.setTalking(true);
      this._talkingTimer = setTimeout(() => {
        this.setTalking(false);
      }, duration * 1000);
    }, delay * 1000);
  }

  /**
   * Shows the player talking, or no longer, from now on.
   * @param {boolean} talking
   */
  setTalking(talking) {
    clearTimeout(this._talkingTimer);
    this._talking = talking;
    this.requestUpdate();
  }

  /** @param {OccupiedSeatData} s */
  _getStatusLabel(s) {
    if (s.disconnected) return { label: "DISCONNECTED", isStatus: true };
    if (s.sittingOut) return { label: "SITTING OUT", isStatus: true };
    if (s.folded) return { label: "FOLDED", isStatus: true };
    if (s.allIn) return;
    if (s.lastAction) return { label: s.lastAction, isStatus: false };
    return;
  }

  /** @param {OccupiedSeatData} seat */
  _renderStatusOrAction(seat) {
    if (seat.bustedPosition !== undefined) {
      return html`<div class="status-label">
        ${formatPosition(seat.bustedPosition)}
      </div>`;
    }
    if ((seat.handResult ?? seat.netResult) !== undefined) return "";
    if (showsHandRank(seat)) return "";
    const status = this._getStatusLabel(seat);
    if (!status) return "";
    return status.isStatus
      ? html`<div class="status-label">${status.label}</div>`
      : html`<div class="last-action">${status.label}</div>`;
  }

  /** @param {OccupiedSeatData} seat */
  _renderStackOrResult(seat) {
    if (seat.bustedPosition !== undefined) {
      return "";
    }
    if (seat.netResult !== undefined) {
      return html`
        <div class="hand-result ${getResultClass(seat.netResult)}">
          ${formatHandResult(seat.netResult, this.displayBigBlind)}
        </div>
        <div class="stack ending-stack">
          ${formatAmount(seat.endingStack, this.displayBigBlind)}
        </div>
      `;
    }
    if (seat.handResult !== undefined) {
      return html`<div class="hand-result ${getResultClass(seat.handResult)}">
        ${formatHandResult(seat.handResult, this.displayBigBlind)}
      </div>`;
    }
    // An all-in stack is always empty, so the label says more.
    return seat.allIn
      ? html`<div class="status-label">ALL-IN</div>`
      : html`<div class="stack">
          ${formatAmount(seat.stack, this.displayBigBlind)}
        </div>`;
  }

  _renderClock() {
    return this.clockRemaining !== undefined
      ? html`<div
          class="clock-countdown ${this.clockRemaining <= 10 ? "urgent" : ""}"
        >
          <span class="clock-countdown-icon" aria-hidden="true"
            >${ICONS.clock}</span
          >
          <span>${this.clockRemaining}s</span>
        </div>`
      : "";
  }

  _renderDealerButton() {
    return this.isButton
      ? html`<span class="dealer-button"
          ><span class="pixel-label">D</span></span
        >`
      : "";
  }
  /** @param {OccupiedSeatData} seat */
  _renderHandRank(seat) {
    return showsHandRank(seat)
      ? html`<div class="hand-rank">${seat.handRank}</div>`
      : "";
  }

  /** @param {OccupiedSeatData} seat */
  _renderBetIndicator(seat) {
    return seat.bet && seat.bet > 0 && !this.hideBet
      ? html`<div class="bet-indicator">
          <phg-chips .amount=${seat.bet}></phg-chips>
          ${formatAmount(seat.bet, this.displayBigBlind)}
        </div>`
      : "";
  }

  /** @param {OccupiedSeatData} seat */
  _renderPlayerInfo(seat) {
    const { player } = seat;
    return html`<div class="player-info">
      <phg-avatar
        .avatar=${this.avatar}
        .playerId=${player.id}
        .revision=${player.avatarRevision}
        .label=${`${player.name ?? "Player"}'s avatar`}
      ></phg-avatar>
      <span class="player-name"
        >${player.name ?? `Seat ${this.seatNumber + 1}`}</span
      >
      ${player.bot ? html`<span class="bot-badge">Bot</span>` : ""}
    </div>`;
  }

  /**
   * After folding, each hole card toggles between shown and mucked. Nothing
   * reaches the table until the hand ends, so the choice stays open.
   * @param {0 | 1} index
   */
  _toggleShowCard(index) {
    if (!cardChoiceOf(this.seat)?.open) return;
    this.dispatchEvent(
      new CustomEvent("toggle-show-card", {
        bubbles: true,
        composed: true,
        detail: { index },
      }),
    );
  }

  /**
   * @param {KeyboardEvent} event
   * @param {0 | 1} index
   */
  _handleCardChoiceKeydown(event, index) {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    this._toggleShowCard(index);
  }

  /**
   * How long a hole card waits for its turn in the deal: each player gets a
   * card in turn, then each gets a second.
   * @param {number} index
   */
  _dealDelay(index) {
    if (this.deal?.turn === undefined) return nothing;
    const turn = index * this.deal.players + this.deal.turn;
    return `--deal-delay: ${turn * DEAL_STEP_MS}ms`;
  }

  /**
   * Marks which cards the player shows, and while the choice is open
   * the card element itself becomes the toggle, so it is never replaced and
   * never replays its deal animation.
   * @param {OccupiedSeatData} seat
   * @param {SeatCard} card
   * @param {0 | 1} index
   */
  _renderHoleCard(seat, card, index) {
    const choice = getHoleCardState(card, seat.cardChoice, index);
    return html`<phg-card
      class=${choice.className}
      role=${choice.toggle?.role ?? nothing}
      tabindex=${choice.toggle?.tabindex ?? nothing}
      aria-pressed=${choice.toggle?.pressed ?? nothing}
      aria-label=${choice.toggle?.label ?? nothing}
      @click=${() => {
        this._toggleShowCard(index);
      }}
      @keydown=${(/** @type {KeyboardEvent} */ event) => {
        this._handleCardChoiceKeydown(event, index);
      }}
      .card=${choice.card}
      style=${this._dealDelay(index)}
      ?winning=${seat.winningCards?.some((winning) => winning === card)}
      ?noAnimation=${this.noAnimation}
      size="large"
    ></phg-card>`;
  }

  /**
   * The seat's hole cards. When the hand is cleared away they turn face down,
   * then go; the same card elements do it, so they flip rather than redeal.
   * @param {OccupiedSeatData} seat
   */
  _renderHoleCards(seat) {
    const leaving = this._leavingCards;
    const shown = leaving ?? seat.cards;
    const cards = leaving
      ? leaving.map(() => /** @type {const} */ ("??"))
      : seat.cards;
    const classes = `hole-cards ${shown.some((card) => card !== "??") ? "revealed" : ""} ${leaving ? "leaving" : ""}`;
    // Hold'em deals two hole cards.
    const content = cards.map((card, index) =>
      this._renderHoleCard(seat, card, /** @type {0 | 1} */ (index)),
    );
    const handleLeft = (/** @type {AnimationEvent} */ event) => {
      if (event.animationName !== "leave-table") return;
      this._leavingCards = undefined;
      this._cardSet++;
      this.requestUpdate();
    };
    // Two identical templates take turns, one per hand, so once cards have
    // left the next ones are new elements: nothing left mid-flip carries over.
    return this._cardSet % 2
      ? html`<div class=${classes} @animationend=${handleLeft}>${content}</div>`
      : html`<div class=${classes} @animationend=${handleLeft}>
          ${content}
        </div>`;
  }

  /**
   * Your own player panel opens settings. It is a button of its own over the
   * panel, so clicking your cards or chips does not open settings.
   */
  /** @param {OccupiedSeatData} seat */
  _renderSettingsButton(seat) {
    if (!this.settingsEnabled || !seat.isCurrentPlayer) return "";
    return html`<button
      type="button"
      class="seat-settings"
      aria-label="Open settings"
      @click=${() => {
        this.dispatchEvent(new CustomEvent("seat-settings", { bubbles: true }));
      }}
    ></button>`;
  }

  /** @param {OccupiedSeatData} seat */
  _renderRangeButton(seat) {
    if (!seat.canInspectRange) return "";
    const name = seat.player.name ?? `Seat ${this.seatNumber + 1}`;
    return html`<button
      type="button"
      class="seat-range"
      aria-label=${`Inspect ${name}'s expected range`}
      @click=${() => {
        this.dispatchEvent(
          new CustomEvent("seat-range", {
            bubbles: true,
            detail: { seat: this.seatNumber },
          }),
        );
      }}
    ></button>`;
  }

  /** A voice playing takes the bubble from a chat message. */
  _renderTalkBubble() {
    if (this._talking) {
      return html`<div
        class="chat-bubble speech-bubble talking-bubble"
        role="img"
        aria-label="Talking"
      >
        ${ICONS.mic}<span class="talking-bars"><i></i><i></i><i></i></span>
      </div>`;
    }
    if (this._activeChat) {
      const message = this._activeChat;
      return html`<div class="chat-bubble speech-bubble">${message}</div>`;
    }
    return "";
  }

  render() {
    const seat = this.seat;
    if (!seat || seat.empty) return "";

    return html`
      <div class="seat-content">
        ${this._renderPlayerInfo(seat)} ${this._renderStackOrResult(seat)}
        ${this._renderClock()} ${this._renderStatusOrAction(seat)}
        ${this._renderHandRank(seat)} ${this._renderHoleCards(seat)}
      </div>
      ${this._renderSettingsButton(seat)} ${this._renderRangeButton(seat)}
      ${
        this._activeEmote
          ? html`<div class="emote-bubble">${this._activeEmote}</div>`
          : ""
      }
      ${this._renderTalkBubble()} ${this._renderBetIndicator(seat)}
      ${this._renderDealerButton()}
    `;
  }
}

customElements.define("phg-seat", Seat);
