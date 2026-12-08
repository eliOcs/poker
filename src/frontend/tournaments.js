import { dispatchNavigate } from "./dispatch-navigate.js";
import { html, LitElement } from "lit";
import {
  BUYIN_PRESETS,
  DEFAULT_BUYIN,
  DEFAULT_TOURNAMENT_SPEED,
} from "../shared/tournament.js";
import { getMttPath } from "../shared/routes.js";
import {
  DEFAULT_TABLE_SIZE,
  getSelectedTableSize,
  getSelectedTournamentSpeed,
  postCreate,
  renderCreatePage,
  renderPresetSelect,
  renderTableSizeSelect,
  renderTournamentSpeedSelect,
} from "./game-create-form.js";

class Tournaments extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      creating: { type: Boolean },
      user: { type: Object },
      selectedBuyIn: { type: Object },
      selectedTableSize: { type: Number },
      selectedSpeed: { type: String },
    };
  }

  constructor() {
    super();
    this.creating = false;
    /** @type {import('../backend/game-routes.js').UserResponse|undefined} */
    this.user = undefined;
    this.selectedBuyIn = DEFAULT_BUYIN;
    this.selectedTableSize = DEFAULT_TABLE_SIZE;
    this.selectedSpeed = DEFAULT_TOURNAMENT_SPEED;
  }

  isSignedUp() {
    return Boolean(this.user?.email);
  }

  requestSignUp() {
    this.dispatchEvent(
      new CustomEvent("open-sign-up", {
        bubbles: true,
      }),
    );
  }

  /** @param {Event} e */
  handleBuyInChange(e) {
    const target = /** @type {HTMLSelectElement} */ (e.target);
    const index = parseInt(target.value, 10);
    this.selectedBuyIn = BUYIN_PRESETS[index] ?? this.selectedBuyIn;
  }

  /** @param {Event} e */
  handleTableSizeChange(e) {
    this.selectedTableSize = getSelectedTableSize(e);
  }

  /** @param {Event} e */
  handleSpeedChange(e) {
    this.selectedSpeed = getSelectedTournamentSpeed(e);
  }

  async createTournament() {
    if (!this.isSignedUp()) {
      this.requestSignUp();
      return;
    }

    this.creating = true;
    try {
      const { id } = await postCreate("/mtt", {
        seats: this.selectedTableSize,
        buyIn: this.selectedBuyIn.amount,
        speed: this.selectedSpeed,
      });
      dispatchNavigate(this, getMttPath(id));
    } catch (err) {
      console.error("Failed to create tournament:", err);
      this.creating = false;
    }
  }

  render() {
    const buyInIndex = BUYIN_PRESETS.findIndex(
      (preset) => preset.amount === this.selectedBuyIn.amount,
    );
    return renderCreatePage(
      "Organize a multi-table tournament for a bigger group. Share the link, let players register, then start when you're ready.",
      html`
        ${renderPresetSelect({
          label: "Buy-In",
          options: BUYIN_PRESETS,
          selectedIndex: buyInIndex,
          onChange: this.handleBuyInChange,
        })}
        ${renderTableSizeSelect({
          selectedTableSize: this.selectedTableSize,
          onChange: this.handleTableSizeChange,
        })}
        ${renderTournamentSpeedSelect({
          selectedSpeed: this.selectedSpeed,
          onChange: this.handleSpeedChange,
          tooltipId: "mtt-speed-tooltip",
          rebuysEnabled: true,
          estimatePlayerCounts: [10, 20, 30],
        })}
        <div class="create-button-row">
          <button
            type="button"
            class="button button--primary button--large"
            ?disabled=${this.creating}
            @click=${() => this.createTournament()}
          >
            ${this.creating ? "Creating..." : "Create Tournament"}
          </button>
        </div>
      `,
    );
  }
}

customElements.define("phg-tournaments", Tournaments);
