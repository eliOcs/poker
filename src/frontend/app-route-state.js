import { matchHistoryRoute, matchLiveRoute } from "../shared/routes.js";
import { HELP_PATH, findHelpArticle } from "../shared/help-articles.js";
import { findLearnChapter } from "../shared/learn-chapters.js";

/**
 * @typedef {import('./app.js').App} App
 * @typedef {NonNullable<ReturnType<typeof matchLiveRoute>>} LiveRoute
 * @typedef {NonNullable<ReturnType<typeof matchHistoryRoute>>} HistoryRoute
 * @typedef {"about" | "help" | "learn" | "learn_chapter" | "learn_preflop" | "play_bots" | "avatar" | "tournaments" | "release_notes" | "home"} StaticPage
 * @typedef {{ liveRoute?: undefined, resourcePath?: undefined }} NoLiveRoute
 * @typedef {{ historyRoute?: undefined, playerProfileId?: undefined }} NoPageDetails
 * @typedef {(
 *   | (NoPageDetails & { page: "game", liveRoute: Exclude<LiveRoute, { kind: "mtt" }>, resourcePath: string })
 *   | (NoPageDetails & { page: "mtt_lobby", liveRoute: Extract<LiveRoute, { kind: "mtt" }>, resourcePath: string })
 *   | (NoLiveRoute & { page: "history", historyRoute: HistoryRoute, playerProfileId?: undefined })
 *   | (NoLiveRoute & { page: "player_profile", playerProfileId: string, historyRoute?: undefined })
 *   | (NoLiveRoute & NoPageDetails & { page: StaticPage })
 * )} AppRoute
 * @typedef {Exclude<AppRoute["page"], "game" | "history">} ShellPage
 */

const PLAYER_PROFILE_ROUTE = /^\/players\/([a-z0-9]+)$/;
/** @type {Map<string, StaticPage>} */
const STATIC_PAGE_BY_PATH = new Map([
  ["/about", "about"],
  ["/learn", "learn"],
  ["/learn/preflop", "learn_preflop"],
  ["/learn/bots", "play_bots"],
  ["/avatar", "avatar"],
  ["/mtt", "tournaments"],
  ["/release-notes", "release_notes"],
]);

/**
 * @param {string} path
 * @returns {AppRoute}
 */
export function parseAppPath(path) {
  const liveRoute = matchLiveRoute(path);
  if (liveRoute) {
    return liveRoute.kind === "mtt"
      ? { page: "mtt_lobby", liveRoute, resourcePath: path }
      : { page: "game", liveRoute, resourcePath: path };
  }

  const historyRoute = matchHistoryRoute(path);
  if (historyRoute) return { page: "history", historyRoute };

  const playerProfileId = path.match(PLAYER_PROFILE_ROUTE)?.[1];
  if (playerProfileId) return { page: "player_profile", playerProfileId };

  if (path === HELP_PATH || findHelpArticle(path)) return { page: "help" };
  if (findLearnChapter(path)) return { page: "learn_chapter" };

  return { page: STATIC_PAGE_BY_PATH.get(path) ?? "home" };
}

/**
 * @param {App} app
 * @param {ReturnType<typeof parseAppPath>} route
 */
export function syncAppRouteState(app, route) {
  if (!route.liveRoute) {
    app.socialAction = undefined;
  }
  syncAppHistoryState(app, route.historyRoute);
  app._playerProfileId = route.playerProfileId;
}

/**
 * @param {App} app
 * @param {HistoryRoute|undefined} historyRoute
 */
export function syncAppHistoryState(app, historyRoute) {
  if (!historyRoute) {
    app._clearHistoryState();
    return;
  }

  const tableId = historyRoute.tableId;

  if (tableId !== app._historyTableId) {
    app._historyTableId = tableId;
    app._historyHandNumber = undefined;
  }

  const handNumber = historyRoute.handNumber;
  if (handNumber !== undefined && handNumber !== app._historyHandNumber) {
    app._historyHandNumber = handNumber;
  }
}

/**
 * @param {string} historyTableId
 * @returns {string}
 */
export function getHistoryApiBase(historyTableId) {
  return `/api/history/${historyTableId}`;
}

/**
 * @param {string} currentPath
 * @param {string|undefined} tableId
 * @returns {boolean}
 */
export function isHistoryRouteForTableId(currentPath, tableId) {
  if (!tableId) return false;
  const historyRoute = matchHistoryRoute(currentPath);
  if (!historyRoute) return false;

  return historyRoute.tableId === tableId;
}
