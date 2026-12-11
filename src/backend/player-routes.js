import { respondWithPage } from "./page-html.js";
import { findPlayerAvatar, getPlayerProfile } from "./player-profile.js";
import { renderProfilePreviewImage } from "./profile-preview-image.js";
import { HttpError } from "./http-error.js";
import { routeParam } from "./http-route-utils.js";
import { getPlayerProfileMeta } from "../shared/page-meta.js";

/**
 * @typedef {import('./http-routes.js').Route} Route
 * @typedef {import('./http-route-utils.js').Game} Game
 * @typedef {import('./http-route-utils.js').Id} Id
 */

/**
 * A player's profile page and the picture its link preview shows, both
 * naming the player and summing up their results.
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
    {
      method: "GET",
      path: /^\/players\/([a-z0-9]+)\/preview\.png$/,
      handler: async ({ res, match }) => {
        const playerId = routeParam(match);
        const profile = await getPlayerProfile(
          games,
          playerId,
          services.mttManager.getTournament,
        );
        if (!profile) throw new HttpError(404, "Player not found");
        const image = await renderProfilePreviewImage(
          profile,
          findPlayerAvatar(playerId),
        );
        res.writeHead(200, {
          "content-type": "image/png",
          "cache-control": "public, max-age=3600",
        });
        res.end(image);
      },
    },
  ];
}
