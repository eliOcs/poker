import * as HandHistory from "./poker/hand-history/index.js";
import { HttpError } from "./http-error.js";
import { respondWithPage } from "./page-html.js";
import { ONLOOKER } from "./onlooker.js";
import { findPlayerAvatar } from "./player-profile.js";
import { renderHandPreviewImage } from "./hand-preview-image.js";
import {
  getOrCreateUser,
  respondWithJson,
  routeParam,
} from "./http-route-utils.js";
import { summarizeHand } from "../shared/hand-preview.js";
import { getHandMeta, getTableHistoryMeta } from "../shared/page-meta.js";
import { summarizeTableHistory } from "./table-history-summary.js";
import { HISTORY_ROUTE } from "../shared/routes.js";

/**
 * @typedef {import('./http-route-utils.js').UserType} UserType
 * @typedef {import('./id.js').Id} Id
 * @typedef {{ hands: import('./poker/hand-history/view.js').HandSummary[], playerId: Id }} HandListResponse
 * @typedef {{ hand: import('./poker/hand-history/view.js').FilteredHand, view: import('./poker/hand-history/view.js').HistoryView, replay: import('./poker/hand-history/replay.js').HandReplay, playerId: Id }} HandResponse
 */

/**
 * A recorded hand as anyone may see it, through a link to it.
 * @param {string} tableId
 * @param {number} handNumber
 */
async function getHandPreview(tableId, handNumber) {
  const hand = await HandHistory.getHand(tableId, handNumber);
  if (!hand) return;
  const view = HandHistory.getHandView(
    HandHistory.filterHandForPlayer(hand, ONLOOKER),
    ONLOOKER,
  );
  return summarizeHand(view, tableId, handNumber);
}

/**
 * @param {string} tableId
 * @param {number} handNumber
 */
async function findHandMeta(tableId, handNumber) {
  const hand = await getHandPreview(tableId, handNumber);
  return hand && getHandMeta(hand);
}

/** @param {string} tableId */
async function findTableHistoryMeta(tableId) {
  const hands = await HandHistory.getAllHands(tableId);
  if (!isNonEmpty(hands)) return;
  return getTableHistoryMeta(summarizeTableHistory(hands));
}

/**
 * @template T
 * @param {T[]} items
 * @returns {items is [T, ...T[]]}
 */
function isNonEmpty(items) {
  return items.length > 0;
}

/**
 * Creates the hand history page and API routes
 * @param {Record<string, UserType>} users
 * @returns {import('./http-routes.js').Route[]}
 */
export function createHistoryRoutes(users) {
  return [
    {
      method: "GET",
      path: HISTORY_ROUTE,
      handler: async ({ req, res, match }) => {
        const tableId = routeParam(match);
        const handNumber = match?.[2];
        await respondWithPage(
          req,
          res,
          routeParam(match, 0),
          handNumber === undefined
            ? await findTableHistoryMeta(tableId)
            : await findHandMeta(tableId, Number(handNumber)),
        );
      },
    },
    {
      method: "GET",
      path: /^\/history\/([a-z0-9]+)\/(\d+)\/preview\.png$/,
      handler: async ({ res, match }) => {
        const hand = await getHandPreview(
          routeParam(match),
          Number(routeParam(match, 2)),
        );
        if (!hand) throw new HttpError(404, "Hand not found");
        // Every hand has a winner.
        const winner =
          /** @type {import("../shared/hand-preview.js").HandWinner} */ (
            hand.winners[0]
          );
        const image = await renderHandPreviewImage(
          hand,
          findPlayerAvatar(winner.id),
        );
        res.writeHead(200, {
          "content-type": "image/png",
          "cache-control": "public, max-age=3600",
        });
        res.end(image);
      },
    },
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
