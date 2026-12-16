import { html } from "lit";
import { ICONS } from "./icons.js";
import "./table-chat.js";

/** Wide enough to dock the chat beside the actions rather than over them. */
export const DOCKED_CHAT_QUERY = "(width >= 1100px) and (height >= 600px)";
const DOCKED_CHAT_CLOSED_KEY = "tableChatClosed";

/**
 * Whether the table chat shows. Docked beside the actions, it stays as the
 * player last left it in this browser. Over the actions, where it hides them,
 * it shows only when asked.
 */
export class TableChatController {
  /** @param {import("lit").ReactiveControllerHost} host */
  constructor(host) {
    this.host = host;
    this.docked = matchMedia(DOCKED_CHAT_QUERY);
    this.dockedOpen = localStorage.getItem(DOCKED_CHAT_CLOSED_KEY) !== "true";
    this.sheetOpen = false;
    this._relayout = () => {
      host.requestUpdate();
    };
    host.addController(this);
  }

  hostConnected() {
    this.docked.addEventListener("change", this._relayout);
  }

  hostDisconnected() {
    this.docked.removeEventListener("change", this._relayout);
  }

  get open() {
    return this.docked.matches ? this.dockedOpen : this.sheetOpen;
  }

  /** The sheet covers the actions, so the player's turn closes it. */
  closeSheet() {
    this.sheetOpen = false;
  }

  /** @param {boolean} open */
  setOpen(open) {
    if (!this.docked.matches) {
      this.sheetOpen = open;
    } else if (open) {
      this.dockedOpen = true;
      localStorage.removeItem(DOCKED_CHAT_CLOSED_KEY);
    } else {
      this.dockedOpen = false;
      localStorage.setItem(DOCKED_CHAT_CLOSED_KEY, "true");
    }
    this.host.requestUpdate();
  }
}

/**
 * @param {import("./index.js").Game} host
 * @param {boolean} canTalk
 */
export function renderTableChat(host, canTalk) {
  // The toggle stays above the chat's corner, to close it again.
  return html`${renderToggle(host.tableChat)}
  ${renderCornerTalkButtons(host.tableChat, canTalk)}
  ${renderChat(host, canTalk)}`;
}

/**
 * Where the chat would cover the actions, as on a phone, the quick ways to
 * talk stay out of it, in the corner across from its toggle, always at hand.
 * @param {TableChatController} chat
 * @param {boolean} canTalk
 */
function renderCornerTalkButtons(chat, canTalk) {
  if (!canTalk || chat.docked.matches) return "";
  return html`<phg-talk-buttons
    class="corner-talk-buttons"
  ></phg-talk-buttons>`;
}

/** @param {TableChatController} chat */
function renderToggle(chat) {
  const label = chat.open ? "Close chat" : "Open chat";
  return html`<button
    type="button"
    class="table-chat-toggle"
    aria-label=${label}
    aria-expanded=${chat.open}
    title=${label}
    @click=${() => {
      chat.setOpen(!chat.open);
    }}
  >
    ${chat.open ? ICONS.chatClose : ICONS.chat}
  </button>`;
}

/**
 * @param {import("./index.js").Game} host
 * @param {boolean} canTalk
 */
function renderChat(host, canTalk) {
  // Closed, the chat stays in the page, hidden, so it can slide away.
  const closed = !host.tableChat.open;
  return html`<phg-table-chat
    ?hidden=${closed}
    ?inert=${closed}
    .entries=${host.tableLog}
    .canTalk=${canTalk}
    .talkButtons=${host.tableChat.docked.matches}
    .displayBigBlind=${host.displayBigBlind}
    @table-chat-send=${(
      /** @type {CustomEvent<{ message: string }>} */ event,
    ) => {
      host.send({ action: "chat", message: event.detail.message });
    }}
  ></phg-table-chat>`;
}
