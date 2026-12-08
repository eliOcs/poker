import { closeAppModal } from "./app-navigation.js";
import { showToast } from "./app-toasts.js";

/** @typedef {import('./app.js').App} App */

/** @param {App} app */
export function syncProfileDraft(app) {
  const editing = app._modal === "settings" || app.path === "/avatar";
  if (!editing) {
    app._settingsDraftActive = false;
    return;
  }
  if (!app.user || app._settingsDraftActive) return;
  app._settingsName = app.user.name ?? "";
  app._settingsVolume = app.user.settings.volume;
  app._settingsVibration = app.user.settings.vibration;
  app._settingsAmountDisplay = app.user.settings.amountDisplay ?? "default";
  app._settingsAvatar = app.user.settings.avatar;
  app._settingsDraftActive = true;
}

/** @param {App} app */
export function closeProfileSettings(app) {
  closeAppModal(app);
}

/**
 * @param {App} app
 * @param {HTMLFormElement} form
 */
export async function saveProfileSettings(app, form) {
  const formData = new FormData(form);
  const volumeValue = formData.get("volume");
  const vibrationValue = formData.get("vibration");
  const name = app._settingsName.trim();
  const saved = await app._updateUser({
    name,
    settings: {
      amountDisplay: app._settingsAmountDisplay,
      volume:
        typeof volumeValue === "string"
          ? Number(volumeValue)
          : app._settingsVolume,
      vibration:
        typeof vibrationValue === "string"
          ? vibrationValue === "true"
          : app._settingsVibration,
      // JSON requires null to explicitly request avatar removal.
      // eslint-disable-next-line no-restricted-syntax
      avatar: app._settingsAvatar ?? null,
    },
  });
  if (!saved) {
    showToast(app, { message: "Unable to save settings", variant: "error" });
    return;
  }
  closeProfileSettings(app);
  showToast(app, { message: "Settings saved", variant: "success" });
}

/**
 * @param {App} app
 * @param {NonNullable<App["_settingsAvatar"]>} avatar
 */
export function applyAvatarDraft(app, avatar) {
  app._settingsAvatar = avatar;
  window.history.back();
}
