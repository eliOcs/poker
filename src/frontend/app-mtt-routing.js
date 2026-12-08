import { getTablePath } from "../shared/routes.js";
import { navigateApp } from "./app-navigation.js";
import { parseAppPath } from "./app-route-state.js";
import { showToast } from "./app-toasts.js";
import { readErrorMessage } from "./read-error-message.js";

/**
 * @typedef {import('./app.js').App} App
 * @typedef {import('../backend/mtt.js').ManagedTournamentView} ManagedTournamentView
 * @typedef {import('../backend/game-routes.js').MttAction} MttAction
 */

/** @type {Record<MttAction, string>} */
const MTT_ACTION_FAILURES = {
  register: "Failed to register",
  unregister: "Failed to unregister",
  start: "Failed to start tournament",
};

/**
 * Syncs MTT route state when the live route changes
 * @param {App} app
 * @param {{ kind: string, tournamentId?: string }|undefined} liveRoute
 */
export function syncMttRoute(app, liveRoute) {
  const tournamentId =
    liveRoute?.kind === "mtt" || liveRoute?.kind === "mtt_table"
      ? liveRoute.tournamentId
      : undefined;
  if (tournamentId === app._mttTournamentId) return;

  app._mttTournamentId = tournamentId;
  app._mttView = undefined;
  app._mttLoading = tournamentId !== undefined;
  app._mttError = "";
  app._mttActionPending = false;
}

/**
 * Sets the MTT lobby override flag
 * @param {App} app
 * @param {boolean} allowMttLobby
 */
export function setMttLobbyOverride(app, allowMttLobby) {
  app._allowMttLobby = allowMttLobby;
}

/**
 * @param {App} app
 * @param {{ kind: string }} liveRoute
 * @returns {boolean}
 */
function shouldStayOnMttLobby(app, liveRoute) {
  return liveRoute.kind === "mtt" && app._allowMttLobby;
}

/**
 * Returns true if the player should be redirected to the given next table.
 * @param {{ kind: string, tableId?: string }} liveRoute
 * @returns {boolean}
 */
function shouldRedirectToTable(liveRoute) {
  return liveRoute.kind === "mtt";
}

/**
 * @param {ReturnType<typeof parseAppPath>["liveRoute"]} liveRoute
 * @returns {liveRoute is { kind: "mtt", tournamentId: string, tableId?: undefined } | { kind: "mtt_table", tournamentId: string, tableId: string }}
 */
function isMttLiveRoute(liveRoute) {
  return liveRoute?.kind === "mtt" || liveRoute?.kind === "mtt_table";
}

/**
 * @param {MttAction} action
 * @param {ManagedTournamentView} tournament
 */
function isQueuedRegistration(action, tournament) {
  return (
    action === "register" &&
    tournament.currentPlayer.status === "registered" &&
    !tournament.currentPlayer.tableId
  );
}

/**
 * Resolves the MTT redirect path if the player should be moved
 * @param {App} app
 * @param {ManagedTournamentView} tournament
 * @param {{ kind: "mtt", tournamentId: string, tableId?: undefined } | { kind: "mtt_table", tournamentId: string, tableId: string }} liveRoute
 * @returns {string|undefined}
 */
export function resolveMttRedirectPath(app, tournament, liveRoute) {
  const nextTableId = tournament.currentPlayer.tableId;
  if (tournament.status !== "running" || !nextTableId) {
    return;
  }

  if (shouldStayOnMttLobby(app, liveRoute)) {
    return;
  }

  if (shouldRedirectToTable(liveRoute)) {
    return getTablePath("mtt", nextTableId, liveRoute.tournamentId);
  }

  return;
}

/**
 * Follows a reseat whose playerMoved event was missed, e.g. while switching
 * sockets. Only applies while viewing the player's previous own table, so
 * players watching another table stay where they are.
 * @param {App} app
 * @param {ManagedTournamentView} tournament
 * @param {string|undefined} previousTableId
 */
export function followMissedReseat(app, tournament, previousTableId) {
  const { liveRoute } = parseAppPath(app.path);
  const tableId = tournament.currentPlayer.tableId;
  if (
    liveRoute?.kind !== "mtt_table" ||
    liveRoute.tableId !== previousTableId ||
    !tableId ||
    tableId === previousTableId
  ) {
    return;
  }

  navigateApp(app, getTablePath("mtt", tableId, liveRoute.tournamentId), {
    replace: true,
  });
}

/**
 * Redirects the app to the correct MTT route if needed
 * @param {App} app
 */
export function maybeRedirectMttRoute(app) {
  const { liveRoute } = parseAppPath(app.path);
  const tournament = app._mttView;
  if (!isMttLiveRoute(liveRoute) || !app._mttTournamentId || !tournament) {
    return;
  }

  const nextPath = resolveMttRedirectPath(app, tournament, liveRoute);
  if (!nextPath || nextPath === app.path) return;

  navigateApp(app, nextPath, { replace: true });
}

/**
 * Performs an MTT action (register, unregister, start, etc.)
 * @param {App} app
 * @param {MttAction} action
 */
export async function performMttAction(app, action) {
  if (!app._mttTournamentId || app._mttActionPending) return;

  app._mttActionPending = true;
  try {
    const res = await fetch(`/api/mtt/${app._mttTournamentId}/${action}`, {
      method: "POST",
    });
    if (!res.ok) {
      throw new Error(await readErrorMessage(res, MTT_ACTION_FAILURES[action]));
    }
    const tournament = /** @type {ManagedTournamentView} */ (await res.json());
    app._mttView = tournament;
    app._mttError = "";
    if (isQueuedRegistration(action, tournament)) {
      showToast(app, {
        message: "Registered. Waiting for a table.",
        variant: "info",
      });
    }
    maybeRedirectMttRoute(app);
  } catch (err) {
    const error = /** @type {Error} */ (err);
    showToast(app, { message: error.message, variant: "error" });
  } finally {
    app._mttActionPending = false;
  }
}

/**
 * Renames the current MTT.
 * @param {App} app
 * @param {string} name
 */
export async function renameMttTournament(app, name) {
  if (!app._mttTournamentId || app._mttActionPending) return;

  app._mttActionPending = true;
  try {
    const res = await fetch(`/api/mtt/${app._mttTournamentId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      throw new Error(
        await readErrorMessage(res, "Failed to rename tournament"),
      );
    }
    app._mttView = /** @type {ManagedTournamentView} */ (await res.json());
    app._mttError = "";
  } catch (err) {
    const error = /** @type {Error} */ (err);
    showToast(app, { message: error.message, variant: "error" });
  } finally {
    app._mttActionPending = false;
  }
}
