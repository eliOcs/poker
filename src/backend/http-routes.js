import { getFilePath, respondWithFile } from "./static-files.js";
import { respondWithPage } from "./page-html.js";
import { getPlayerProfile } from "./player-profile.js";
import { routeParam } from "./http-route-utils.js";
import { getPlayerProfileMeta } from "../shared/page-meta.js";
import { createSignInRoutes } from "./sign-in-routes.js";
import { createGameRoutes } from "./game-routes.js";
import { createLearnRoutes } from "./learn-routes.js";
import { createBotRoutes } from "./bot-routes.js";
import { UNAVAILABLE_BOT_ENGINE } from "./bot-engine.js";
import { createHistoryRoutes } from "./history-routes.js";
import {
  HISTORY_ROUTE,
  LIVE_BOTS_ROUTE,
  LIVE_CASH_ROUTE,
  LIVE_SITNGO_ROUTE,
  LIVE_MTT_ROUTE,
  LIVE_MTT_TABLE_ROUTE,
} from "../shared/routes.js";

export { parseCookies, getOrCreateUser } from "./http-route-utils.js";

/**
 * @typedef {import('./http-route-utils.js').UserType} UserType
 * @typedef {import('./http-route-utils.js').Game} Game
 * @typedef {import('./http-route-utils.js').Id} Id
 * @typedef {import('http').IncomingMessage} Request
 * @typedef {import('http').ServerResponse} Response
 */

/**
 * @typedef {object} RouteContext
 * @property {Request} req
 * @property {Response} res
 * @property {RegExpMatchArray|undefined} match
 * @property {Record<string, UserType>} users
 * @property {Map<Id, Game>} games
 * @property {(gameId: Id) => void} broadcast
 * @property {import('./logger.js').Log} log
 */

/**
 * @typedef {object} Route
 * @property {string} method
 * @property {RegExp|string} path
 * @property {(ctx: RouteContext) => Promise<void>|void} handler
 */

/**
 * Creates a route that serves the single-page app
 * @param {string|RegExp} path
 * @returns {Route}
 */
function spaPageRoute(path) {
  return {
    method: "GET",
    path,
    handler: ({ req, res }) => respondWithPage(req, res, requestPathname(req)),
  };
}

/**
 * A profile's link preview names the player and sums up their results.
 * @param {Map<Id, Game>} games
 * @param {import('./player-profile.js').GetLiveTournament} getLiveTournament
 * @returns {Route}
 */
function playerProfilePageRoute(games, getLiveTournament) {
  return {
    method: "GET",
    path: /^\/players\/([a-z0-9]+)$/,
    handler: async ({ req, res, match }) => {
      const profile = await getPlayerProfile(
        games,
        routeParam(match),
        getLiveTournament,
      );
      await respondWithPage(
        req,
        res,
        requestPathname(req),
        profile ? getPlayerProfileMeta(profile) : undefined,
      );
    },
  };
}

/** @param {Request} req */
function requestPathname(req) {
  // A request the HTTP server parsed always has its URL.
  return new URL(/** @type {string} */ (req.url), "http://localhost").pathname;
}

/**
 * Creates the routes array
 * @param {Record<string, UserType>} users
 * @param {Map<Id, Game>} games
 * @param {(gameId: Id) => void} broadcast
 * @param {{
 *   mttManager: Parameters<typeof createGameRoutes>[3]["mttManager"],
 *   sendTournamentStartEmail?: Parameters<typeof createGameRoutes>[3]["sendTournamentStartEmail"],
 *   sendSignInEmail?: NonNullable<Parameters<typeof createSignInRoutes>[0]>["sendSignInEmail"],
 *   clientConnections?: NonNullable<Parameters<typeof createSignInRoutes>[0]>["clientConnections"],
 *   botEngine?: Parameters<typeof createBotRoutes>[2],
 *   broadcastGameMessage: Parameters<typeof createBotRoutes>[3],
 * }} services
 * @returns {Route[]}
 */
export function createRoutes(users, games, broadcast, services) {
  return [
    {
      method: "GET",
      path: "/up",
      handler: ({ res }) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("OK");
      },
    },
    spaPageRoute("/"),
    ...createGameRoutes(users, games, broadcast, {
      mttManager: services.mttManager,
      sendTournamentStartEmail: services.sendTournamentStartEmail,
    }),
    ...createSignInRoutes({
      sendSignInEmail: services.sendSignInEmail,
      clientConnections: services.clientConnections,
    }),
    spaPageRoute(LIVE_CASH_ROUTE),
    spaPageRoute(LIVE_SITNGO_ROUTE),
    spaPageRoute(LIVE_MTT_ROUTE),
    spaPageRoute(LIVE_MTT_TABLE_ROUTE),
    spaPageRoute(HISTORY_ROUTE),
    playerProfilePageRoute(games, (tournamentId) =>
      services.mttManager.getTournament(tournamentId),
    ),
    spaPageRoute("/mtt"),
    spaPageRoute("/about"),
    spaPageRoute("/learn"),
    spaPageRoute("/learn/preflop"),
    ...createLearnRoutes(),
    spaPageRoute("/learn/bots"),
    spaPageRoute(LIVE_BOTS_ROUTE),
    ...createBotRoutes(
      users,
      games,
      services.botEngine ?? UNAVAILABLE_BOT_ENGINE,
      services.broadcastGameMessage,
    ),
    spaPageRoute("/avatar"),
    spaPageRoute("/release-notes"),
    spaPageRoute("/auth/email-sign-in/callback"),
    ...createHistoryRoutes(users),
  ];
}

/**
 * @param {Route["path"]} routePath
 * @param {string} url
 * @returns {{ matched: boolean, match?: RegExpMatchArray }}
 */
function matchRoutePath(routePath, url) {
  if (typeof routePath === "string") {
    return { matched: routePath === url };
  }

  const match = url.match(routePath);
  return match ? { matched: true, match } : { matched: false };
}

/**
 * @param {Request} req
 * @param {Response} res
 * @param {Route[]} routes
 * @param {Omit<RouteContext, 'req'|'res'|'match'>} context
 */
export async function handleRequest(req, res, routes, context) {
  const pathname = requestPathname(req);
  // A request the HTTP server parsed always has its method.
  const method = /** @type {string} */ (req.method);

  for (const route of routes) {
    if (route.method !== method) continue;

    const routeMatch = matchRoutePath(route.path, pathname);
    if (!routeMatch.matched) continue;

    await route.handler({
      ...context,
      req,
      res,
      match: routeMatch.match,
    });
    return;
  }

  // Static file fallback
  const filePath = getFilePath(pathname);
  if (method === "GET" && filePath) {
    respondWithFile(req, res, filePath);
    return;
  }

  res.writeHead(404);
  res.end();
}
