import { html, LitElement } from "lit";
import { getTablePath } from "../shared/routes.js";
import { dispatchNavigate } from "./dispatch-navigate.js";
import { readErrorMessage } from "./read-error-message.js";

/** Opens a new bot table and moves to it, or says why it cannot. */
class PlayBots extends LitElement {
  static properties = {
    error: { state: true },
  };

  constructor() {
    super();
    this.error = "";
  }

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    void this.openTable();
  }

  async openTable() {
    this.error = "";
    try {
      const response = await fetch("/api/learn/bots", { method: "POST" });
      if (!response.ok) {
        throw new Error(
          await readErrorMessage(response, "Could not open a bot table"),
        );
      }
      const { id } =
        /** @type {import('../backend/game-routes.js').CreatedGameResponse<"bots">} */ (
          await response.json()
        );
      if (!this.isConnected) return;
      dispatchNavigate(this, getTablePath("bots", id), { replace: true });
    } catch (error) {
      // fetch, response.json and readErrorMessage reject only with Errors
      const { message } = /** @type {Error} */ (error);
      this.error = `${message}. Please try again later.`;
    }
  }

  render() {
    return html`<main class="main">
      <article class="static-article">
        <h1>Play vs bots</h1>
        ${
          this.error
            ? html`<p role="alert">${this.error}</p>
                <button class="button" @click=${() => this.openTable()}>
                  Try again
                </button>`
            : html`<p role="status">Dealing you in…</p>`
        }
      </article>
    </main>`;
  }
}

customElements.define("phg-play-bots", PlayBots);
