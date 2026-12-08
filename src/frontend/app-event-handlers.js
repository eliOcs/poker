import {
  getUnhandledRejectionDetails,
  getWindowErrorDetails,
} from "./error-reporting.js";
import { requestSignIn } from "./app-auth.js";
import {
  applyAppRoute,
  browserNavigation,
  handleAppLinkClick,
  interceptNavigation,
  navigateApp,
  openAppModal,
} from "./app-navigation.js";
import { showToast } from "./app-toasts.js";

/**
 * @typedef {import('./app.js').App} App
 * @typedef {import('../backend/client-message.js').ClientMessageInput} ClientMessageInput
 */

function getCurrentReturnPath() {
  const url = new URL(window.location.href);
  url.searchParams.delete("modal");
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Builds the app's event handlers, bound to it, so the same functions can be
 * added and removed.
 * @param {App} app
 */
export function createAppEventHandlers(app) {
  return {
    /** @param {Event} event */
    popState(event) {
      const state = /** @type {PopStateEvent} */ (event).state;
      applyAppRoute(app, window.location.href, state);
    },
    /** @param {Event} event */
    navigation(event) {
      interceptNavigation(app, /** @type {NavigateEvent} */ (event));
    },
    /** @param {Event} event */
    appLinkClick(event) {
      handleAppLinkClick(app, /** @type {MouseEvent} */ (event));
    },
    visibilityChange() {
      if (document.visibilityState === "visible") {
        app._resumeConnectionIfNeeded();
      }
    },
    /** @param {Event} event */
    pageShow(event) {
      if (/** @type {PageTransitionEvent} */ (event).persisted) {
        app._resumeConnectionIfNeeded();
      }
    },
    online() {
      app._resumeConnectionIfNeeded();
    },
    /** @param {Event} event */
    navigate(event) {
      const detail =
        /** @type {CustomEvent<{ path: string, allowMttLobby?: boolean, replace?: boolean }>} */ (
          event
        ).detail;
      navigateApp(app, detail.path, {
        allowMttLobby: detail.allowMttLobby === true,
        replace: detail.replace === true,
      });
    },
    /** @param {Event} event */
    toast(event) {
      showToast(
        app,
        /** @type {CustomEvent<import('./toasts.js').Toast>} */ (event).detail,
      );
    },
    /** @param {Event} event */
    handSelect(event) {
      const detail = /** @type {CustomEvent<{ handNumber: number }>} */ (event)
        .detail;
      app.handleHandSelect(detail.handNumber);
    },
    /** @param {Event} event */
    gameAction(event) {
      app.sendToGame(
        /** @type {CustomEvent<ClientMessageInput>} */ (event).detail,
      );
    },
    /** @param {Event} event */
    updateUser(event) {
      void app._updateUser(
        /** @type {CustomEvent<Parameters<App["_updateUser"]>[0]>} */ (event)
          .detail,
      );
    },
    /** @param {Event} event */
    async requestSignIn(event) {
      const detail =
        /** @type {CustomEvent<{ email: string, name?: string }>} */ (event)
          .detail;
      if (detail.name !== undefined) {
        await app._updateUser({ name: detail.name });
      }
      await requestSignIn(app, detail.email, getCurrentReturnPath());
    },
    openSettings() {
      openAppModal(app, "settings");
    },
    openSignIn() {
      openAppModal(app, "sign-in");
    },
    openSignUp() {
      openAppModal(app, "sign-up");
    },
    /** @param {Event} event */
    mttAction(event) {
      const detail =
        /** @type {CustomEvent<{ action: import('../backend/game-routes.js').MttAction }>} */ (
          event
        ).detail;
      void app.performMttAction(detail.action);
    },
    /** @param {Event} event */
    mttRename(event) {
      const detail = /** @type {CustomEvent<{ name: string }>} */ (event)
        .detail;
      void app.renameMttTournament(detail.name);
    },
    /** @param {Event} event */
    windowError(event) {
      app.reportFrontendError(
        getWindowErrorDetails(/** @type {ErrorEvent} */ (event)),
      );
    },
    /** @param {Event} event */
    unhandledRejection(event) {
      app.reportFrontendError(
        getUnhandledRejectionDetails(
          /** @type {PromiseRejectionEvent} */ (event),
        ),
      );
    },
  };
}

/** @typedef {ReturnType<typeof createAppEventHandlers>} AppEventHandlers */

/**
 * @param {App} app
 * @returns {[EventTarget, string, EventListener][]}
 */
function getAppListeners(app) {
  const handlers = app._eventHandlers;
  const navigation = browserNavigation();
  return [
    navigation
      ? [navigation, "navigate", handlers.navigation]
      : [window, "popstate", handlers.popState],
    [window, "error", handlers.windowError],
    [window, "unhandledrejection", handlers.unhandledRejection],
    [window, "pageshow", handlers.pageShow],
    [window, "online", handlers.online],
    [document, "visibilitychange", handlers.visibilityChange],
    [app, "click", handlers.appLinkClick],
    [app, "navigate", handlers.navigate],
    [app, "toast", handlers.toast],
    [app, "hand-select", handlers.handSelect],
    [app, "game-action", handlers.gameAction],
    [app, "update-user", handlers.updateUser],
    [app, "request-sign-in", handlers.requestSignIn],
    [app, "open-settings", handlers.openSettings],
    [app, "open-sign-in", handlers.openSignIn],
    [app, "open-sign-up", handlers.openSignUp],
    [app, "mtt-action", handlers.mttAction],
    [app, "mtt-rename", handlers.mttRename],
  ];
}

/**
 * Attaches global and component event listeners for the app
 * @param {App} app
 */
export function connectAppEventHandlers(app) {
  for (const [target, type, handler] of getAppListeners(app)) {
    target.addEventListener(type, handler);
  }
}

/**
 * Detaches global and component event listeners for the app
 * @param {App} app
 */
export function disconnectAppEventHandlers(app) {
  for (const [target, type, handler] of getAppListeners(app)) {
    target.removeEventListener(type, handler);
  }
}
