import { html, LitElement } from "lit";
import {
  renderAvatarMakerActions,
  renderAvatarMakerLoading,
} from "./avatar-maker-actions.js";
import { drawAvatar, drawAvatarPartPreview } from "./avatar-drawing.js";
import {
  ADJUSTMENT_STEPS,
  ADJUSTMENTS,
  BACKGROUND_COLORS,
  DEFAULT_EDITOR_AVATAR,
  PART_COLORS,
  RANDOM_ADJUSTMENT_STEPS,
  getAdjustmentControls,
  getAdjustmentValue,
  getColorChoices,
  getStyleChoices,
  hasColorPalette,
  stepAdjustment,
} from "./avatar-maker-data.js";
import { configureAvatarMaker } from "./avatar-maker-controller.js";
import { loadAllAvatarSprites } from "./avatar-sprite-loader.js";
import { ICONS } from "./icons.js";
import { COLORABLE_EYE_TYPES } from "./avatar-sprite-data.js";
import { AVATAR_TYPES } from "../shared/avatar.js";

/**
 * @typedef {import('./avatar-maker-data.js').Avatar} Avatar
 * @typedef {import('./avatar-maker-data.js').AvatarPartId} AvatarPartId
 * @typedef {import('./avatar-maker-data.js').EditorPartId} EditorPartId
 * @typedef {import('./avatar-maker-data.js').AdjustmentKey} AdjustmentKey
 * @typedef {import('./avatar-maker-data.js').AdjustmentStep} AdjustmentStep
 * @typedef {import('./avatar-maker-data.js').EditablePart} EditablePart
 * @typedef {import('./avatar-maker-data.js').AdjustmentControl} AdjustmentControl
 * @typedef {import('./avatar-maker-data.js').StyleChoice} StyleChoice
 * @typedef {import('./avatar-maker-data.js').ColorChoice} ColorChoice
 * @typedef {import('lit').TemplateResult | string} AdjustmentSymbol
 */

/** @type {{ id: EditorPartId, label: string, showStyles?: false }[]} */
const TAB_PARTS = [
  { id: "face", label: "Face" },
  { id: "eyes", label: "Eyes" },
  { id: "eyebrows", label: "Eyebrows" },
  { id: "nose", label: "Nose" },
  { id: "mouth", label: "Mouth" },
  { id: "ears", label: "Ears" },
  { id: "hair", label: "Hair" },
  { id: "facialHair", label: "Facial hair" },
  { id: "clothes", label: "Clothes", showStyles: false },
];
const TABS = TAB_PARTS.map((tab) => ({
  ...tab,
  types: AVATAR_TYPES[tab.id],
}));

/** @type {Record<keyof typeof PART_COLORS, string>} */
const PALETTE_LABELS = {
  face: "Skin color",
  eyes: "Eye color",
  eyebrows: "Hair color",
  hair: "Hair color",
  facialHair: "Hair color",
  clothes: "Clothes color",
};

/** @type {Record<AdjustmentKey, [AdjustmentSymbol, AdjustmentSymbol]>} */
const ADJUSTMENT_SYMBOLS = {
  position: [ICONS.up, ICONS.down],
  horizontalPosition: [ICONS.left, ICONS.right],
  spacing: ["→←", "←→"],
  rotation: ["↺", "↻"],
  size: [ICONS.minus, ICONS.plus],
};

export class AvatarMaker extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      activeTab: { type: String },
      avatar: { type: Object },
      canvasSize: { state: true },
      assetsLoading: { state: true },
      assetsError: { state: true },
    };
  }

  constructor() {
    super();
    /** @type {EditorPartId} */
    this.activeTab = "face";
    /** @type {Avatar} */
    this.avatar = cloneAvatar(DEFAULT_EDITOR_AVATAR);
    this.canvasSize = 360;
    configureAvatarMaker(this);
    this.assetsLoading = true;
    this.assetsError = false;
    this.assetsReady = this.loadAssets();
  }

  async loadAssets() {
    this.assetsLoading = true;
    this.assetsError = false;
    try {
      await loadAllAvatarSprites();
    } catch {
      this.assetsError = true;
    } finally {
      this.assetsLoading = false;
    }
  }

  updated() {
    if (this.assetsLoading || this.assetsError) return;
    const canvas = this.querySelector("canvas");
    if (!(canvas instanceof HTMLCanvasElement)) {
      throw new Error("Avatar preview canvas not found");
    }
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Avatar preview canvas context unavailable");
    drawAvatar(context, this.avatar);

    this.querySelectorAll("canvas[data-part]").forEach((preview) => {
      if (!(preview instanceof HTMLCanvasElement)) {
        throw new Error("Avatar style preview canvas not found");
      }
      const partId = /** @type {import('../shared/avatar.js').AvatarPartId} */ (
        preview.dataset.part
      );
      const type = /** @type {string} */ (preview.dataset.type);
      const previewContext = preview.getContext("2d");
      if (!previewContext) {
        throw new Error("Avatar style preview canvas context unavailable");
      }
      drawAvatarPartPreview(previewContext, this.avatar, partId, type);
    });
  }

  render() {
    if (this.assetsLoading || this.assetsError) {
      return renderAvatarMakerLoading(this);
    }
    const tab = TABS.find(({ id }) => id === this.activeTab);
    if (!tab) throw new Error(`Unknown avatar maker tab: ${this.activeTab}`);
    /** @type {EditablePart} */
    const part = this.avatar[tab.id];

    return html`
      <main class="main">
        <div class="content avatar-maker__workspace">
          <section class="avatar-maker__preview" aria-label="Avatar preview">
            <div class="avatar-maker__canvas-frame">
              <canvas
                width=${this.canvasSize}
                height=${this.canvasSize}
                role="img"
                aria-label="Preview of your customized avatar"
              ></canvas>
            </div>
          </section>

          <section class="avatar-maker__customizer">
            <section
              class="panel avatar-maker__editor"
              aria-label="Avatar customization"
            >
              ${this.renderTabs()}
              <div
                class="avatar-maker__controls"
                role="tabpanel"
                aria-labelledby=${`avatar-tab-${tab.id}`}
              >
                ${
                  tab.showStyles === false
                    ? ""
                    : html`
                        <div class="avatar-maker__options">
                          ${getStyleChoices(tab.id).map((choice) =>
                            this.renderTypeOption(
                              choice,
                              part.type === choice.type,
                            ),
                          )}
                        </div>
                      `
                }
                <div class="avatar-maker__fine-tuning">
                  ${
                    ADJUSTMENTS[tab.id].length === 0
                      ? ""
                      : html`
                          <div class="avatar-maker__adjustments">
                            ${getAdjustmentControls(tab.id).map((control) =>
                              this.renderAdjustment(
                                control,
                                getAdjustmentValue(this.avatar, control),
                              ),
                            )}
                          </div>
                        `
                  }
                  ${this.renderColors(tab.id, part.color, part.type)}
                  ${tab.id === "clothes" ? this.renderBackgroundColors() : ""}
                </div>
              </div>
            </section>
            ${renderAvatarMakerActions(this)}
          </section>
        </div>
      </main>
    `;
  }

  renderTabs() {
    return html`
      <div
        class="avatar-maker__tabs"
        role="tablist"
        aria-label="Avatar features"
      >
        ${TABS.map(
          (tab) => html`
            <button
              id=${`avatar-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected=${this.activeTab === tab.id ? "true" : "false"}
              tabindex=${this.activeTab === tab.id ? "0" : "-1"}
              @click=${() => {
                this.activeTab = tab.id;
              }}
              @keydown=${this.handleTabKeydown}
            >
              ${tab.label}
            </button>
          `,
        )}
      </div>
    `;
  }

  /**
   * @param {StyleChoice} choice
   * @param {boolean} selected
   */
  renderTypeOption(choice, selected) {
    const { partId, type } = choice;
    return html`
      <button
        type="button"
        class=${`avatar-maker__option ${selected ? "is-selected" : ""}`}
        aria-pressed=${selected ? "true" : "false"}
        @click=${() => {
          this.updateType(choice);
        }}
      >
        <span
          class=${`avatar-maker__option-icon avatar-maker__option-icon--${toKebabCase(partId)}`}
          aria-hidden="true"
        >
          <canvas
            width="96"
            height="64"
            data-part=${partId}
            data-type=${type}
          ></canvas>
        </span>
        <span>${formatLabel(type)}</span>
      </button>
    `;
  }

  /**
   * @param {AdjustmentControl} control
   * @param {AdjustmentStep} value
   */
  renderAdjustment(control, value) {
    const { partId, adjustment } = control;
    return html`
      <div class="avatar-maker__adjustment">
        <span>${adjustment.label}</span>
        <div class="avatar-maker__stepper">
          <button
            class="button button--muted button--compact"
            type="button"
            aria-label=${`${adjustment.low} ${getTabLabel(partId)}`}
            ?disabled=${value <= -2}
            @click=${() => {
              this.updateAdjustment(control, stepAdjustment(value, -1));
            }}
          >
            <span class="button__icon"
              >${getAdjustmentSymbol(partId, adjustment.key, -1)}</span
            >
          </button>
          <div
            class="avatar-maker__meter"
            role="group"
            aria-label=${`${adjustment.label}: ${value}`}
          >
            ${ADJUSTMENT_STEPS.map(
              (step) =>
                html`<button
                  type="button"
                  class=${step === value ? "is-active" : ""}
                  aria-label=${`Set ${getTabLabel(partId)} ${adjustment.label.toLowerCase()} to ${step}`}
                  aria-pressed=${step === value}
                  @click=${() => {
                    this.updateAdjustment(control, step);
                  }}
                ></button>`,
            )}
          </div>
          <button
            class="button button--muted button--compact"
            type="button"
            aria-label=${`${adjustment.high} ${getTabLabel(partId)}`}
            ?disabled=${value >= 2}
            @click=${() => {
              this.updateAdjustment(control, stepAdjustment(value, 1));
            }}
          >
            <span class="button__icon"
              >${getAdjustmentSymbol(partId, adjustment.key, 1)}</span
            >
          </button>
        </div>
      </div>
    `;
  }

  /**
   * @param {AvatarPartId} partId
   * @param {string | undefined} selectedColor
   * @param {string} selectedType
   */
  renderColors(partId, selectedColor, selectedType) {
    if (
      !hasColorPalette(partId) ||
      (partId === "eyes" && !COLORABLE_EYE_TYPES.includes(selectedType))
    ) {
      return "";
    }
    return this.renderColorPalette(
      PALETTE_LABELS[partId],
      getColorChoices(partId),
      selectedColor,
    );
  }

  renderBackgroundColors() {
    return this.renderColorPalette(
      "Background color",
      getColorChoices("background"),
      this.avatar.background.color,
    );
  }

  /**
   * @param {string} label
   * @param {ColorChoice[]} choices
   * @param {string | undefined} selectedColor
   */
  renderColorPalette(label, choices, selectedColor) {
    return html`
      <fieldset class="avatar-maker__colors">
        <legend>${label}</legend>
        <div>
          ${choices.map(
            (choice, index) => html`
              <button
                type="button"
                class=${`button ${choice.color === selectedColor ? "is-selected" : ""}`}
                style=${`--swatch-color: ${choice.color}`}
                aria-label=${
                  label === "Background color" || label === "Clothes color"
                    ? `${label} ${index + 1}`
                    : `Color ${index + 1}`
                }
                aria-pressed=${choice.color === selectedColor ? "true" : "false"}
                @click=${() => {
                  this.updateColor(choice);
                }}
              ></button>
            `,
          )}
        </div>
      </fieldset>
    `;
  }

  /** @param {StyleChoice} choice */
  updateType({ partId, type }) {
    this.avatar = {
      ...this.avatar,
      [partId]: { ...this.avatar[partId], type },
    };
    this.emitChange();
  }

  /** @param {ColorChoice} choice */
  updateColor({ partId, color }) {
    this.avatar = {
      ...this.avatar,
      [partId]: { ...this.avatar[partId], color },
    };
    this.emitChange();
  }

  /**
   * @param {AdjustmentControl} control
   * @param {AdjustmentStep} value
   */
  updateAdjustment({ partId, adjustment }, value) {
    this.avatar = {
      ...this.avatar,
      [partId]: { ...this.avatar[partId], [adjustment.key]: value },
    };
    this.emitChange();
  }

  randomize() {
    const avatar = cloneAvatar(DEFAULT_EDITOR_AVATAR);
    for (const tab of TABS) {
      /** @type {EditablePart} */
      const part = avatar[tab.id];
      part.type = pickRandom(tab.types);
      for (const adjustment of ADJUSTMENTS[tab.id]) {
        part[adjustment.key] = pickRandom(RANDOM_ADJUSTMENT_STEPS);
      }
      if (hasColorPalette(tab.id)) part.color = pickRandom(PART_COLORS[tab.id]);
    }
    avatar.background.color = pickRandom(BACKGROUND_COLORS);
    this.avatar = avatar;
    this.emitChange();
  }

  emitChange() {
    this.dispatchEvent(
      new CustomEvent("avatar-changed", {
        detail: { avatar: cloneAvatar(this.avatar) },
        bubbles: true,
      }),
    );
  }

  /** @param {KeyboardEvent} event */
  handleTabKeydown(event) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = TABS.findIndex(({ id }) => id === this.activeTab);
    if (currentIndex < 0) {
      throw new Error(`Unknown avatar maker tab: ${this.activeTab}`);
    }
    const nextIndex = getNextTabIndex(event.key, currentIndex);
    const nextTab = TABS[nextIndex];
    if (!nextTab)
      throw new Error(`Avatar maker tab index out of range: ${nextIndex}`);
    this.activeTab = nextTab.id;
    this.updateComplete.then(() => {
      const tab = /** @type {HTMLElement | null} */ (
        this.querySelector(`#avatar-tab-${this.activeTab}`)
      );
      if (!tab)
        throw new Error(
          `Avatar maker tab element not found: ${this.activeTab}`,
        );
      tab.focus();
    });
  }
}

/**
 * @template T
 * @param {readonly T[]} values - at least one
 * @returns {T}
 */
function pickRandom(values) {
  return /** @type {T} */ (values[Math.floor(Math.random() * values.length)]);
}

/**
 * @param {string} key
 * @param {number} currentIndex
 */
function getNextTabIndex(key, currentIndex) {
  if (key === "Home") return 0;
  if (key === "End") return TABS.length - 1;
  const direction = key === "ArrowRight" ? 1 : -1;
  return (currentIndex + direction + TABS.length) % TABS.length;
}

/** @param {AvatarPartId} partId */
function getTabLabel(partId) {
  const tab = TABS.find(({ id }) => id === partId);
  if (!tab) throw new Error(`Unknown avatar maker part: ${partId}`);
  return tab.label;
}

/**
 * @param {AvatarPartId} partId
 * @param {AdjustmentKey} key
 * @param {-1 | 1} direction
 */
function getAdjustmentSymbol(partId, key, direction) {
  /** @type {[AdjustmentSymbol, AdjustmentSymbol]} */
  const symbols =
    key === "rotation" && partId === "eyes"
      ? ["↻↺", "↺↻"]
      : ADJUSTMENT_SYMBOLS[key];
  return symbols[direction < 0 ? 0 : 1];
}

/**
 * @param {Avatar} avatar
 * @returns {Avatar}
 */
function cloneAvatar(avatar) {
  return structuredClone(avatar);
}

/** @param {string} value */
function formatLabel(value) {
  return value
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (letter) => letter.toUpperCase());
}

/** @param {string} value */
function toKebabCase(value) {
  return value.replace(/([A-Z])/g, "-$1").toLowerCase();
}

customElements.define("phg-avatar-maker", AvatarMaker);
