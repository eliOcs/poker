import { html, LitElement } from "lit";
import { formatAmount } from "./currency.js";
import { ICONS } from "./icons.js";
import { RANK_DISPLAY, splitCard } from "../shared/cards.js";
import { SUIT_ICONS } from "./suit-icon.js";
import { formatCurrency } from "../shared/currency.js";
import { formatPosition } from "./seat-utils.js";

/**
 * @typedef {import("../backend/poker/table-log.js").TableLogEntry} TableLogEntry
 * @typedef {Exclude<TableLogEntry, { kind: "hand" | "board" | "blinds" }>} SpokenEntry
 * @typedef {Extract<TableLogEntry, { kind: "blinds" }>} BlindsEntry
 */

const STREET_NAMES = { flop: "Flop", turn: "Turn", river: "River" };

/** Within this many pixels of the end, the log follows new entries. */
const FOLLOW_SLACK_PX = 8;

const SEAT_CHANGES = {
  join: "joins the table",
  leave: "leaves the table",
  sitOut: "sits out",
  sitIn: "sits back in",
};

const ACTION_VERBS = {
  fold: "folds",
  check: "checks",
  call: "calls",
  bet: "bets",
  raise: "raises to",
};

/**
 * What each kind of entry says after its speaker's name.
 * @type {{ [Kind in SpokenEntry["kind"]]: (entry: Extract<SpokenEntry, { kind: Kind }>, displayBigBlind: number | undefined) => unknown }}
 */
const WORDS = {
  chat: (entry) => entry.message,
  emote: (entry) => html`<span class="table-chat__emoji">${entry.emoji}</span>`,
  voice: () => html`<span class="table-chat__voice">${ICONS.mic}</span> talks`,
  action: (entry, displayBigBlind) => {
    if (!("amount" in entry)) return ACTION_VERBS[entry.action];
    const wager = `${ACTION_VERBS[entry.action]} ${formatAmount(entry.amount, displayBigBlind)}`;
    return entry.allIn ? `${wager}, all-in` : wager;
  },
  win: (entry, displayBigBlind) => {
    const won = `wins ${formatAmount(entry.amount, displayBigBlind)}`;
    return entry.hand ? `${won} with ${entry.hand}` : won;
  },
  seat: (entry, displayBigBlind) =>
    entry.change === "buyIn"
      ? `buys in for ${formatAmount(entry.amount, displayBigBlind)}`
      : SEAT_CHANGES[entry.change],
  place: (entry) =>
    entry.place === 1
      ? "wins the tournament"
      : `finishes ${formatPosition(entry.place)}`,
  move: (entry) => `moves to ${entry.tableName}`,
  show: (entry) => html`shows${entry.cards.map(renderCard)}`,
};

/**
 * @param {SpokenEntry} entry
 * @param {number | undefined} displayBigBlind
 */
function renderWords(entry, displayBigBlind) {
  // Each wording takes the entries of the kind that selects it.
  const words =
    /** @type {(entry: SpokenEntry, displayBigBlind: number | undefined) => unknown} */ (
      WORDS[entry.kind]
    );
  return words(entry, displayBigBlind);
}

/**
 * Blinds read in chips, since big blinds would only restate the level.
 * @param {BlindsEntry} entry
 */
function describeBlinds({ level, small, big, ante }) {
  const blinds = `Level ${level}: blinds ${formatCurrency(small)}/${formatCurrency(big)}`;
  return ante ? `${blinds}, ante ${formatCurrency(ante)}` : blinds;
}

/** @param {import("../shared/cards.js").Card} card */
function renderCard(card) {
  const [rank, suit] = splitCard(card);
  const red = "hd".includes(suit);
  return html` <span
    class="table-chat__card ${red ? "table-chat__card--red" : ""}"
    >${RANK_DISPLAY[rank]}${SUIT_ICONS[suit]}</span
  >`;
}

/**
 * @param {TableLogEntry} entry
 * @param {number | undefined} displayBigBlind
 */
function renderEntry(entry, displayBigBlind) {
  if (entry.kind === "hand") {
    return html`<li class="table-chat__hand">Hand #${entry.handNumber}</li>`;
  }
  if (entry.kind === "blinds") {
    return html`<li class="table-chat__announcement">
      ${describeBlinds(entry)}
    </li>`;
  }
  if (entry.kind === "board") {
    return html`<li class="table-chat__board">
      ${STREET_NAMES[entry.street]}:${entry.cards.map(renderCard)}
    </li>`;
  }
  return html`<li class="table-chat__entry table-chat__entry--${entry.kind}">
    <span class="table-chat__speaker"
      >${entry.name ?? `Seat ${entry.seat + 1}`}:</span
    >
    ${renderWords(entry, displayBigBlind)}
  </li>`;
}

/**
 * The table's log and, for a seated player, the line to talk to the table.
 * Sending is left to the table, which knows the connection.
 */
export class TableChat extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      entries: { type: Array },
      canTalk: { type: Boolean },
      displayBigBlind: { type: Number },
      _talking: { state: true },
    };
  }

  constructor() {
    super();
    /** @type {TableLogEntry[]} */
    this.entries = [];
    this.canTalk = false;
    /**
     * Amounts show in big blinds of this size, or in dollars without one.
     * @type {number | undefined}
     */
    this.displayBigBlind = undefined;
    this._followsLog = true;
    this._talking = false;
  }

  get _log() {
    return /** @type {HTMLElement} */ (this.querySelector(".table-chat__log"));
  }

  firstUpdated() {
    // The log grows without an update too: its text rewraps as the font
    // loads or the panel resizes.
    this._resizes = new ResizeObserver(() => {
      this._follow();
    });
    this._resizes.observe(this._log);
    this._resizes.observe(/** @type {Element} */ (this._log.firstElementChild));
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._resizes?.disconnect();
  }

  updated() {
    this._follow();
  }

  _follow() {
    if (this._followsLog) this._log.scrollTop = this._log.scrollHeight;
  }

  _trackFollowing() {
    const log = this._log;
    this._followsLog =
      log.scrollHeight - log.scrollTop - log.clientHeight <= FOLLOW_SLACK_PX;
  }

  /** @param {string} type */
  _dispatch(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true }));
  }

  /** @param {SubmitEvent & { currentTarget: HTMLFormElement }} event */
  _send(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const message = /** @type {HTMLInputElement} */ (
      form.elements.namedItem("message")
    ).value.trim();
    if (!message) return;
    this._dispatch("table-chat-send", { message });
    form.reset();
  }

  _startTalking() {
    this._talking = true;
    this._dispatch("voice-talk-start");
  }

  _stopTalking() {
    this._talking = false;
    this._dispatch("voice-talk-stop");
  }

  /**
   * Space or Enter, held on the focused button, talks as a press does.
   * @param {KeyboardEvent} event
   */
  _talkKey(event) {
    if (event.key !== " " && event.key !== "Enter") return;
    if (event.type === "keyup") this._stopTalking();
    else if (!event.repeat) this._startTalking();
  }

  _renderMic() {
    return html`<button
      type="button"
      class="button table-chat__emote table-chat__mic ${
        this._talking ? "button--danger" : ""
      }"
      aria-label="Hold to talk"
      aria-pressed=${this._talking}
      title="Hold to talk"
      @pointerdown=${this._startTalking}
      @pointerup=${this._stopTalking}
      @pointerleave=${this._stopTalking}
      @pointercancel=${this._stopTalking}
      @blur=${this._stopTalking}
      @keydown=${this._talkKey}
      @keyup=${this._talkKey}
      @contextmenu=${(/** @type {Event} */ event) => {
        event.preventDefault();
      }}
    >
      ${ICONS.mic}
    </button>`;
  }

  _renderTalk() {
    if (!this.canTalk) return "";
    return html`<form class="table-chat__talk" @submit=${this._send}>
      <input
        name="message"
        aria-label="Message"
        placeholder="Say something..."
        maxlength="100"
        autocomplete="off"
        enterkeyhint="send"
      />
      <button type="submit" class="button button--action">Send</button>
      <button
        type="button"
        class="button table-chat__emote"
        aria-label="Emote"
        title="Emote"
        @click=${() => {
          this._dispatch("open-emote-picker");
        }}
      >
        ${ICONS.emote}
      </button>
      ${this._renderMic()}
    </form>`;
  }

  render() {
    return html`<section class="table-chat" aria-label="Table chat">
      <div class="table-chat__log" @scroll=${this._trackFollowing}>
        <ol aria-live="polite">
          ${this.entries.map((entry) =>
            renderEntry(entry, this.displayBigBlind),
          )}
        </ol>
      </div>
      ${this._renderTalk()}
    </section>`;
  }
}

customElements.define("phg-table-chat", TableChat);
