import { respondWithPage } from "./page-html.js";
import { getPlayerProfile } from "./player-profile.js";
import { routeParam } from "./http-route-utils.js";
import { getPlayerProfileMeta } from "../shared/page-meta.js";

/**
 * @typedef {import('./http-routes.js').Route} Route
 * @typedef {import('./http-route-utils.js').Game} Game
 * @typedef {import('./http-route-utils.js').Id} Id
 */

/**
 * A player's profile page, whose link preview names the player and sums up
 * their results.
 * @param {Map<Id, Game>} games
 * @param {{ mttManager: { getTournament: import('./player-profile.js').GetLiveTournament } }} services
 * @returns {Route[]}
 */
export function createPlayerRoutes(games, services) {
  return [
    {
      method: "GET",
      path: /^\/players\/([a-z0-9]+)$/,
      handler: async ({ req, res, match }) => {
        const playerId = routeParam(match);
        const profile = await getPlayerProfile(
          games,
          playerId,
          services.mttManager.getTournament,
        );
        await respondWithPage(
          req,
          res,
          `/players/${playerId}`,
          profile ? getPlayerProfileMeta(profile) : undefined,
        );
      },
    },
  ];
}
