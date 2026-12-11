import { respondWithPage } from "./page-html.js";
import { ONLOOKER } from "./onlooker.js";
import { routeParam } from "./http-route-utils.js";
import { getTournamentMeta } from "../shared/page-meta.js";
import { LIVE_MTT_ROUTE, LIVE_MTT_TABLE_ROUTE } from "../shared/routes.js";
import { summarizeTournament } from "../shared/tournament-preview.js";

/**
 * @typedef {{ findTournamentView: ReturnType<typeof import('./mtt.js').createMttManager>["findTournamentView"] }} TournamentViews
 */

/**
 * A tournament's lobby and table pages, named after the tournament and
 * telling how it is played and how far it has got.
 * @param {{ mttManager: TournamentViews }} services
 * @returns {import('./http-routes.js').Route[]}
 */
export function createTournamentPageRoutes({ mttManager }) {
  /**
   * @param {string} tournamentId
   * @param {string} [tableId]
   */
  function getMeta(tournamentId, tableId) {
    const view = mttManager.findTournamentView(tournamentId, ONLOOKER);
    if (!view) return;
    const table = view.tables.find(
      (candidate) => candidate.tableId === tableId,
    );
    return getTournamentMeta(summarizeTournament(view), table?.tableName);
  }

  return [
    {
      method: "GET",
      path: LIVE_MTT_ROUTE,
      handler: ({ req, res, match }) =>
        respondWithPage(
          req,
          res,
          routeParam(match, 0),
          getMeta(routeParam(match)),
        ),
    },
    {
      method: "GET",
      path: LIVE_MTT_TABLE_ROUTE,
      handler: ({ req, res, match }) =>
        respondWithPage(
          req,
          res,
          routeParam(match, 0),
          getMeta(routeParam(match), routeParam(match, 2)),
        ),
    },
  ];
}
