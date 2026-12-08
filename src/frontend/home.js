import { dispatchNavigate } from "./dispatch-navigate.js";
import { html, LitElement } from "lit";
import {
  PRESETS as STAKES_PRESETS,
  DEFAULT as DEFAULT_STAKES,
} from "../shared/stakes.js";
import {
  BUYIN_PRESETS,
  DEFAULT_BUYIN,
  DEFAULT_TOURNAMENT_SPEED,
} from "../shared/tournament.js";
import { getTablePath } from "../shared/routes.js";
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

class Home extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      creating: { type: Boolean },
      selectedGameType: { type: String },
      selectedStakes: { type: Object },
      selectedBuyIn: { type: Object },
      selectedSpeed: { type: String },
      selectedTableSize: { type: Number },
    };
  }

  constructor() {
    super();
    this.creating = false;
    /** @type {"cash" | "sitngo"} */
    this.selectedGameType = "cash";
    this.selectedStakes = DEFAULT_STAKES;
    this.selectedBuyIn = DEFAULT_BUYIN;
    this.selectedSpeed = DEFAULT_TOURNAMENT_SPEED;
    this.selectedTableSize = DEFAULT_TABLE_SIZE;
  }

  /** @param {Event} e */
  handleGameTypeChange(e) {
    const target = /** @type {HTMLInputElement} */ (e.target);
    // The radios offer only cash and Sit & Go
    this.selectedGameType = /** @type {"cash" | "sitngo"} */ (target.value);
    this.selectedTableSize = DEFAULT_TABLE_SIZE;
  }

  /** @param {Event} e */
  handleStakesChange(e) {
    const target = /** @type {HTMLSelectElement} */ (e.target);
    const index = parseInt(target.value, 10);
    this.selectedStakes = STAKES_PRESETS[index] ?? this.selectedStakes;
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

  async createGame() {
    this.creating = true;
    try {
      const { id, type } =
        this.selectedGameType === "cash"
          ? await postCreate("/cash", {
              small: this.selectedStakes.small,
              big: this.selectedStakes.big,
              seats: this.selectedTableSize,
            })
          : await postCreate("/sitngo", {
              seats: this.selectedTableSize,
              buyIn: this.selectedBuyIn.amount,
              speed: this.selectedSpeed,
            });
      dispatchNavigate(this, getTablePath(type, id));
    } catch (err) {
      console.error("Failed to create game:", err);
      this.creating = false;
    }
  }

  render() {
    const selectedIndex = STAKES_PRESETS.findIndex(
      (stakes) =>
        stakes.small === this.selectedStakes.small &&
        stakes.big === this.selectedStakes.big,
    );
    const buyInIndex = BUYIN_PRESETS.findIndex(
      (preset) => preset.amount === this.selectedBuyIn.amount,
    );
    const isCash = this.selectedGameType === "cash";
    return renderCreatePage(
      "Create a table, share the link, and start playing right away. No sign-up required.",
      html`
        <div class="game-type-selector">
          <span class="stakes-label">Game Type</span>
          <div class="radio-group">
            <label>
              <input
                type="radio"
                name="gameType"
                value="cash"
                ?checked=${isCash}
                @change=${this.handleGameTypeChange}
              />
              Cash
            </label>
            <label>
              <input
                type="radio"
                name="gameType"
                value="sitngo"
                ?checked=${this.selectedGameType === "sitngo"}
                @change=${this.handleGameTypeChange}
              />
              Sit & Go
            </label>
          </div>
        </div>
        ${
          isCash
            ? renderPresetSelect({
                label: "Stakes",
                options: STAKES_PRESETS,
                selectedIndex,
                onChange: this.handleStakesChange,
              })
            : renderPresetSelect({
                label: "Buy-In",
                options: BUYIN_PRESETS,
                selectedIndex: buyInIndex,
                onChange: this.handleBuyInChange,
              })
        }
        ${
          isCash
            ? ""
            : renderTournamentSpeedSelect({
                selectedSpeed: this.selectedSpeed,
                onChange: this.handleSpeedChange,
                tooltipId: "sitngo-speed-tooltip",
              })
        }
        ${renderTableSizeSelect({
          selectedTableSize: this.selectedTableSize,
          onChange: this.handleTableSizeChange,
        })}
        <div class="create-button-row">
          <button
            type="button"
            class="button button--primary button--large"
            ?disabled=${this.creating}
            @click=${this.createGame}
          >
            ${this.creating ? "Creating..." : "Create Game"}
          </button>
        </div>
      `,
    );
  }
}

customElements.define("phg-home", Home);
