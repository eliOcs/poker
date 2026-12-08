import { showToast } from "./app-toasts.js";

/** @typedef {import('./app.js').App} App */

/**
 * @typedef {{ allowMttLobby?: boolean, modalEntry?: boolean }} AppNavigationState
 * @typedef {{ path: string, allowMttLobby?: boolean }} AppNavigationDetail
 */

const APP_MODALS = /** @type {const} */ ([
  "settings",
  "sign-in",
  "sign-up",
  "learn-details",
]);
/** @typedef {(typeof APP_MODALS)[number]} AppModal */
/** @type {Map<string, number>} */
const handledNavigationRoutes = new Map();

export function browserNavigation() {
  return /** @type {any} */ (globalThis).navigation;
}

export function supportsNavigationApi() {
  const navigation = browserNavigation();
  return (
    typeof navigation?.addEventListener === "function" &&
    typeof navigation?.navigate === "function"
  );
}

/** @param {URL} url */
function routeUrl(url) {
  return `${url.pathname}${url.search}${url.hash}`;
}

/** @param {string} path */
function normalizeUrl(path) {
  return new URL(path, window.location.origin);
}

/**
 * @param {URL|string} url
 * @returns {AppModal|undefined}
 */
export function getAppModal(url) {
  const parsedUrl = typeof url === "string" ? normalizeUrl(url) : url;
  const value = parsedUrl.searchParams.get("modal");
  return APP_MODALS.find((modal) => modal === value);
}

/** @param {string} route */
function rememberHandledNavigation(route) {
  handledNavigationRoutes.set(
    route,
    (handledNavigationRoutes.get(route) ?? 0) + 1,
  );
}

/** @param {string} route */
function consumeHandledNavigation(route) {
  const count = handledNavigationRoutes.get(route) ?? 0;
  if (count <= 0) return false;

  if (count === 1) {
    handledNavigationRoutes.delete(route);
  } else {
    handledNavigationRoutes.set(route, count - 1);
  }
  return true;
}

/**
 * @param {App} app
 * @param {URL|string} url
 * @param {AppNavigationState|null|undefined} [state]
 */
export function applyAppRoute(app, url, state = {}) {
  const nextUrl = typeof url === "string" ? normalizeUrl(url) : url;
  const navigationState = state ?? {};
  app._setMttLobbyOverride(Boolean(navigationState.allowMttLobby));
  app.path = nextUrl.pathname;
  app._modal = getAppModal(nextUrl);
  app._modalHistoryEntry = navigationState.modalEntry === true;
}

/**
 * @param {App} app
 * @param {string} path
 * @param {{ replace?: boolean, allowMttLobby?: boolean, modalEntry?: boolean }} [options]
 */
export function navigateApp(app, path, options = {}) {
  const url = normalizeUrl(path);
  const state = {
    allowMttLobby: options.allowMttLobby === true,
    modalEntry: options.modalEntry === true,
  };

  if (supportsNavigationApi()) {
    const route = routeUrl(url);
    rememberHandledNavigation(route);
    try {
      const navigationResult = browserNavigation().navigate(route, {
        history: options.replace ? "replace" : "push",
        state,
      });
      void navigationResult?.finished
        ?.catch(() => {})
        ?.finally(() => {
          consumeHandledNavigation(route);
        });
    } catch {
      consumeHandledNavigation(route);
      if (options.replace) {
        history.replaceState(state, "", route);
      } else {
        history.pushState(state, "", route);
      }
    }
    applyAppRoute(app, url, state);
    return;
  }

  if (options.replace) {
    history.replaceState(state, "", routeUrl(url));
  } else {
    history.pushState(state, "", routeUrl(url));
  }
  applyAppRoute(app, url, state);
}

/**
 * @param {App} app
 * @param {AppModal} modal
 * @param {{ replace?: boolean }} [options]
 */
export function openAppModal(app, modal, options = {}) {
  const url = new URL(window.location.href);
  const currentModal = getAppModal(url);
  url.searchParams.set("modal", modal);
  const replace = options.replace === true || currentModal !== undefined;
  navigateApp(app, routeUrl(url), {
    replace,
    allowMttLobby: app._allowMttLobby,
    modalEntry: replace ? app._modalHistoryEntry : true,
  });
}

/**
 * @param {App} app
 */
export function closeAppModal(app) {
  if (!app._modal) return;

  if (app._modalHistoryEntry) {
    app._modalHistoryEntry = false;
    window.history.back();
    return;
  }

  const url = new URL(window.location.href);
  url.searchParams.delete("modal");
  navigateApp(app, routeUrl(url), {
    replace: true,
    allowMttLobby: app._allowMttLobby,
  });
}

/**
 * @param {MouseEvent} event
 * @returns {HTMLAnchorElement|undefined}
 */
function findAnchor(event) {
  return (
    event
      .composedPath()
      .find((target) => target instanceof HTMLAnchorElement) ?? undefined
  );
}

/**
 * @param {MouseEvent} event
 */
function isPlainLeftClick(event) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/**
 * @param {HTMLAnchorElement} anchor
 */
function isAppAnchor(anchor) {
  if (anchor.target && anchor.target !== "_self") return false;
  if (anchor.hasAttribute("download") || !anchor.href) return false;
  const url = new URL(anchor.href);
  return (
    url.origin === window.location.origin &&
    (url.pathname !== window.location.pathname || !url.hash)
  );
}

/**
 * @param {MouseEvent} event
 * @param {HTMLAnchorElement} anchor
 */
function shouldHandleAnchorClick(event, anchor) {
  return isPlainLeftClick(event) && isAppAnchor(anchor);
}

/**
 * @param {any} event
 */
export function shouldInterceptNavigation(event) {
  if (!event.canIntercept) return false;
  if (event.hashChange || event.downloadRequest || event.formData) {
    return false;
  }

  const url = new URL(event.destination.url);
  if (url.origin !== window.location.origin) return false;

  return (
    event.navigationType !== "reload" && event.navigationType !== "replace"
  );
}

/**
 * @param {App} app
 * @param {NavigateEvent} event
 * @returns {boolean} whether the traversal was held
 */
function holdTraversalLeavingSeat(app, event) {
  // Browsers let a page cancel a traversal only after user activation, and
  // never one that leaves the document.
  if (event.navigationType !== "traverse" || !event.cancelable) return false;

  const destinationKey = event.destination.key;
  if (app._confirmedTraversalKey === destinationKey) {
    app._confirmedTraversalKey = undefined;
    return false;
  }
  if (!app._leavesActiveSeat(new URL(event.destination.url).pathname)) {
    return false;
  }

  event.preventDefault();
  app._heldTraversalKey = destinationKey;
  return true;
}

/**
 * @param {App} app
 * @param {string} destinationKey
 */
export async function continueHeldTraversal(app, destinationKey) {
  app._heldTraversalKey = undefined;
  app._confirmedTraversalKey = destinationKey;
  const { committed, finished } = navigation.traverseTo(destinationKey);
  try {
    await Promise.all([committed, finished]);
  } catch {
    app._confirmedTraversalKey = undefined;
    showToast(app, { message: "Unable to leave the table", variant: "error" });
  }
}

/**
 * @param {App} app
 */
export function cancelHeldTraversal(app) {
  app._heldTraversalKey = undefined;
}

/**
 * @param {App} app
 * @param {any} event
 */
export function interceptNavigation(app, event) {
  if (holdTraversalLeavingSeat(app, event)) return;

  const destinationUrl = new URL(event.destination.url);
  if (consumeHandledNavigation(routeUrl(destinationUrl))) {
    if (event.canIntercept) {
      event.intercept({ handler() {} });
    }
    return;
  }
  if (!shouldInterceptNavigation(event)) return;

  const destinationState =
    /** @type {AppNavigationState} */ (event.destination.getState?.()) ?? {};

  event.intercept({
    handler() {
      applyAppRoute(app, destinationUrl, destinationState);
    },
  });
}

/**
 * @param {App} app
 * @param {MouseEvent} event
 */
export function handleAppLinkClick(app, event) {
  const anchor = findAnchor(event);
  if (!anchor || !shouldHandleAnchorClick(event, anchor)) return;

  event.preventDefault();
  navigateApp(app, anchor.href, {
    replace: anchor.dataset.appHistory === "replace",
  });
}
