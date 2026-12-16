import { html, LitElement } from "lit";
import { ICONS } from "./icons.js";

/**
 * The quick ways to talk to the table: the emote picker, and the mic to hold
 * while talking. The table, which holds the picker and the microphone, takes
 * the events they send up.
 */
export class TalkButtons extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return { _talking: { state: true } };
  }

  constructor() {
    super();
    this._talking = false;
  }

  /** @param {string} type */
  _dispatch(type) {
    this.dispatchEvent(new CustomEvent(type, { bubbles: true }));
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
      class="button talk-buttons__button talk-buttons__mic ${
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

  render() {
    return html`<button
        type="button"
        class="button talk-buttons__button"
        aria-label="Emote"
        title="Emote"
        @click=${() => {
          this._dispatch("open-emote-picker");
        }}
      >
        ${ICONS.emote}
      </button>
      ${this._renderMic()}`;
  }
}

customElements.define("phg-talk-buttons", TalkButtons);
