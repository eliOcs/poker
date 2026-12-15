import { html, LitElement } from "lit";
import { formatAmount } from "./currency.js";
import { ICONS } from "./icons.js";

/**
 * @typedef {import("../backend/poker/table-log.js").TableLogEntry} TableLogEntry
 * @typedef {Exclude<TableLogEntry, { kind: "hand" }>} SpokenEntry
 */

/** Within this many pixels of the end, the log follows new entries. */
const FOLLOW_SLACK_PX = 8;

const ACTION_VERBS = {
  fold: "folds",
  check: "checks",
  call: "calls",
  bet: "bets",
  raise: "raises to",
};

/**
 * @param {SpokenEntry} entry
 * @param {number | undefined} displayBigBlind
 */
function renderWords(entry, displayBigBlind) {
  if (entry.kind === "chat") return entry.message;
  if (entry.kind === "emote") {
    return html`<span class="table-chat__emoji">${entry.emoji}</span>`;
  }
  if (!("amount" in entry)) return ACTION_VERBS[entry.action];
  const wager = `${ACTION_VERBS[entry.action]} ${formatAmount(entry.amount, displayBigBlind)}`;
  return entry.allIn ? `${wager}, all-in` : wager;
}

/**
 * @param {TableLogEntry} entry
 * @param {number | undefined} displayBigBlind
 */
function renderEntry(entry, displayBigBlind) {
  if (entry.kind === "hand") {
    return html`<li class="table-chat__hand">Hand #${entry.handNumber}</li>`;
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
  }

  willUpdate() {
    const log = this.querySelector(".table-chat__log");
    this._followsLog =
      !log ||
      log.scrollHeight - log.scrollTop - log.clientHeight <= FOLLOW_SLACK_PX;
  }

  updated() {
    const log = this.querySelector(".table-chat__log");
    if (log && this._followsLog) log.scrollTop = log.scrollHeight;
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
        🙂
      </button>
    </form>`;
  }

  render() {
    return html`<section class="table-chat" aria-label="Table chat">
      <button
        type="button"
        class="table-chat__close"
        aria-label="Close chat"
        title="Close chat"
        @click=${() => {
          this._dispatch("close-table-chat");
        }}
      >
        ${ICONS.close}
      </button>
      <ol class="table-chat__log" aria-live="polite">
        ${this.entries.map((entry) => renderEntry(entry, this.displayBigBlind))}
      </ol>
      ${this._renderTalk()}
    </section>`;
  }
}

customElements.define("phg-table-chat", TableChat);
