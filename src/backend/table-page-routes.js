import { respondWithPage } from "./page-html.js";
import { routeParam } from "./http-route-utils.js";
import { bringBackGame } from "./upgrade-game-resolver.js";
import { summarizeTable } from "./table-summary.js";
import { getTableMeta } from "../shared/page-meta.js";
import { LIVE_CASH_ROUTE, LIVE_SITNGO_ROUTE } from "../shared/routes.js";

/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./id.js').Id} Id
 */

/**
 * A cash table's or Sit & Go's page, named after its stakes or buy-in and
 * telling who is in it.
 * @param {Map<Id, Game>} games
 * @returns {import('./http-routes.js').Route[]}
 */
export function createTablePageRoutes(games) {
  return /** @type {const} */ ([
    ["cash", LIVE_CASH_ROUTE],
    ["sitngo", LIVE_SITNGO_ROUTE],
  ]).map(([kind, path]) => ({
    method: "GET",
    path,
    handler: ({ req, res, match }) => {
      const game = bringBackGame(games, routeParam(match));
      return respondWithPage(
        req,
        res,
        routeParam(match, 0),
        game?.kind === kind ? getTableMeta(summarizeTable(game)) : undefined,
      );
    },
  }));
}
