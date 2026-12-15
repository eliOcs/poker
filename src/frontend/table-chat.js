import { html, LitElement } from "lit";
import { ICONS } from "./icons.js";

/** @typedef {import("../backend/poker/table-log.js").TableLogEntry} TableLogEntry */

/** Within this many pixels of the end, the log follows new entries. */
const FOLLOW_SLACK_PX = 8;

/** @param {TableLogEntry} entry */
function renderEntry(entry) {
  return html`<li class="table-chat__entry">
    <span class="table-chat__speaker"
      >${entry.name ?? `Seat ${entry.seat + 1}`}:</span
    >
    ${
      entry.kind === "chat"
        ? entry.message
        : html`<span class="table-chat__emoji">${entry.emoji}</span>`
    }
  </li>`;
}

/** The table's log, for everyone at the table to read. */
export class TableChat extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      entries: { type: Array },
    };
  }

  constructor() {
    super();
    /** @type {TableLogEntry[]} */
    this.entries = [];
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
        ${this.entries.map(renderEntry)}
      </ol>
    </section>`;
  }
}

customElements.define("phg-table-chat", TableChat);
