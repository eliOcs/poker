import { showToast } from "./app-toasts.js";
import { readErrorMessage } from "./read-error-message.js";

/** @typedef {import('./app.js').App} App */

/**
 * @param {App} app
 * @param {string} email
 * @param {string} returnPath
 */
export async function requestSignIn(app, email, returnPath) {
  try {
    const res = await fetch("/api/sign-in-links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, returnPath }),
    });
    if (res.ok) {
      showToast(app, {
        message: "Sign-in link sent",
        variant: "success",
      });
      return;
    }

    showToast(app, {
      message: await readErrorMessage(res, "Unable to send sign-in link"),
      variant: "error",
    });
  } catch {
    showToast(app, {
      message: "Unable to send sign-in link",
      variant: "error",
    });
  }
}
