import { html } from "lit";
import { renderModal } from "./modal.js";
import "./avatar.js";
import {
  closeProfileSettings,
  saveProfileSettings,
} from "./app-profile-actions.js";

/** @typedef {import('./app.js').App} App */

const SETTINGS_VOLUME_LABELS = ["Off", "25%", "75%", "100%"];
const SETTINGS_VOLUME_STEPS = [0, 0.25, 0.75, 1];
/** @type {[App["_settingsAmountDisplay"], string][]} */
const AMOUNT_DISPLAY_OPTIONS = [
  ["default", "Default"],
  ["currency", "Currency"],
  ["bb", "Big Blinds"],
];
const SETTINGS_TURN_VIBRATION_OPTIONS = [
  { label: "Off", value: false },
  { label: "On", value: true },
];

/**
 * @param {App} app
 */
export function renderProfileSettingsModal(app) {
  if (app._modal !== "settings") return "";

  return renderModal(
    "Settings",
    () => {
      closeProfileSettings(app);
    },
    html`<form
      class="settings-content"
      @submit=${(
        /** @type {SubmitEvent & { currentTarget: HTMLFormElement }} */ event,
      ) => {
        event.preventDefault();
        void saveProfileSettings(app, event.currentTarget);
      }}
    >
      <label for="profile-settings-name-input">Name</label>
      <input
        id="profile-settings-name-input"
        name="name"
        type="text"
        placeholder="Enter your name"
        maxlength="20"
        autofocus
        .value=${app._settingsName}
        @input=${(
          /** @type {InputEvent & { currentTarget: HTMLInputElement }} */ event,
        ) => {
          app._settingsName = event.currentTarget.value;
        }}
      />
      <fieldset class="avatar-setting">
        <legend>Avatar</legend>
        <div class="avatar-setting__content">
          <phg-avatar
            .avatar=${app._settingsAvatar}
            .label=${
              app._settingsAvatar ? "Current avatar" : "No avatar selected"
            }
          ></phg-avatar>
          <div class="avatar-setting__actions">
            <button
              class="button button--danger"
              type="button"
              ?disabled=${!app._settingsAvatar}
              @click=${() => {
                app._settingsAvatar = undefined;
              }}
            >
              Remove
            </button>
            <a class="button button--muted" href="/avatar">Change</a>
          </div>
        </div>
      </fieldset>
      <fieldset>
        <legend>Sound Volume</legend>
        <div class="volume-slider">
          ${SETTINGS_VOLUME_STEPS.map(
            (value, index) => html`
              <label class=${app._settingsVolume === value ? "active" : ""}>
                <input
                  type="radio"
                  name="volume"
                  value=${value}
                  .checked=${app._settingsVolume === value}
                  @change=${() => {
                    app._settingsVolume = value;
                  }}
                />
                ${SETTINGS_VOLUME_LABELS[index]}
              </label>
            `,
          )}
        </div>
      </fieldset>
      <fieldset>
        <legend>Vibration</legend>
        <div class="volume-slider">
          ${SETTINGS_TURN_VIBRATION_OPTIONS.map(
            ({ label, value }) => html`
              <label class=${app._settingsVibration === value ? "active" : ""}>
                <input
                  type="radio"
                  name="vibration"
                  value=${String(value)}
                  .checked=${app._settingsVibration === value}
                  @change=${() => {
                    app._settingsVibration = value;
                  }}
                />
                ${label}
              </label>
            `,
          )}
        </div>
      </fieldset>
      <fieldset>
        <legend>Table amounts</legend>
        <div class="volume-slider">
          ${AMOUNT_DISPLAY_OPTIONS.map(
            ([value, label]) =>
              html`<label
                class=${app._settingsAmountDisplay === value ? "active" : ""}
              >
                <input
                  type="radio"
                  name="amountDisplay"
                  value=${value}
                  .checked=${app._settingsAmountDisplay === value}
                  @change=${() => {
                    app._settingsAmountDisplay = value;
                  }}
                />
                ${label}
              </label>`,
          )}
        </div>
      </fieldset>
      <div class="buttons">
        <button
          type="button"
          class="button button--muted"
          @click=${() => {
            closeProfileSettings(app);
          }}
        >
          Cancel
        </button>
        <button type="submit" class="button button--action">Save</button>
      </div>
    </form>`,
  );
}
