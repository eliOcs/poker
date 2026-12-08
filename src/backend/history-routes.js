import * as HandHistory from "./poker/hand-history/index.js";
import { HttpError } from "./http-error.js";
import {
  getOrCreateUser,
  respondWithJson,
  routeParam,
} from "./http-route-utils.js";

/**
 * @typedef {import('./http-route-utils.js').UserType} UserType
 * @typedef {import('./id.js').Id} Id
 * @typedef {{ hands: import('./poker/hand-history/view.js').HandSummary[], playerId: Id }} HandListResponse
 * @typedef {{ hand: import('./poker/hand-history/view.js').FilteredHand, view: import('./poker/hand-history/view.js').HistoryView, replay: import('./poker/hand-history/replay.js').HandReplay, playerId: Id }} HandResponse
 */

/**
 * Creates hand history API routes
 * @param {Record<string, UserType>} users
 * @returns {import('./http-routes.js').Route[]}
 */
export function createHistoryRoutes(users) {
  return [
    {
      method: "GET",
      path: /^\/api\/history\/([a-z0-9]+)$/,
      handler: async ({ req, res, match, log }) => {
        const tableId = routeParam(match);
        const user = getOrCreateUser(req, res, users, log);

        const hands = await HandHistory.getAllHands(tableId);
        const summaries = hands.map((hand) =>
          HandHistory.getHandSummary(hand, user.id),
        );
        respondWithJson(
          res,
          /** @satisfies {HandListResponse} */ ({
            hands: summaries,
            playerId: user.id,
          }),
        );
      },
    },
    {
      method: "GET",
      path: /^\/api\/history\/([a-z0-9]+)\/(\d+)$/,
      handler: async ({ req, res, match, log }) => {
        const tableId = routeParam(match);
        const handNumber = parseInt(routeParam(match, 2), 10);
        const user = getOrCreateUser(req, res, users, log);

        const hand = await HandHistory.getHand(tableId, handNumber);
        if (!hand) {
          throw new HttpError(404, "Hand not found");
        }

        const filteredHand = HandHistory.filterHandForPlayer(hand, user.id);
        const view = HandHistory.getHandView(filteredHand, user.id);
        const replay = HandHistory.getHandReplay(filteredHand, user.id, view);
        respondWithJson(
          res,
          /** @satisfies {HandResponse} */ ({
            hand: filteredHand,
            view,
            replay,
            playerId: user.id,
          }),
        );
      },
    },
  ];
}
