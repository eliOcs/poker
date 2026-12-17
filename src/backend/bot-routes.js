import * as PokerGame from "./poker/game.js";
import * as Player from "./poker/player.js";
import * as HandHistory from "./poker/hand-history/index.js";
import { closeHand } from "./poker/game-hand-lifecycle.js";
import { canInspectBotRange } from "./poker/player-view.js";
import { seatIndex } from "./poker/seat-index.js";
import { HttpError } from "./http-error.js";
import { getOrCreateUser, respondWithJson } from "./http-route-utils.js";
import { createBotTable, isBotTableLearner } from "./bot-table.js";
import { estimateBotOpponentRange } from "./bot-opponent-range.js";

const BOT_RANGE_ROUTE =
  /^\/api\/learn\/bots\/([a-z0-9]+)\/seats\/([0-5])\/range$/;

/**
 * @typedef {import('./http-route-utils.js').UserType} UserType
 * @typedef {import('./http-route-utils.js').Game} Game
 * @typedef {import('./id.js').Id} Id
 * @typedef {import('./poker/game.js').BroadcastHandler} BroadcastHandler
 */

/**
 * A learner keeps one bot table: opening a new one ends the previous one, and
 * leaving ends it. Ending a table records the hand that just ended, which
 * would otherwise wait for the next hand or for its players' choices.
 * @param {Map<Id, Game>} games
 * @param {Id} userId
 * @param {BroadcastHandler} broadcast
 */
function endBotTables(games, userId, broadcast) {
  for (const [gameId, game] of games) {
    if (game.kind !== "bots" || !isBotTableLearner(game, userId)) continue;
    PokerGame.stopGameTick(game);
    const handData = closeHand(game);
    if (handData) broadcast({ type: "handEnded", game, ...handData });
    games.delete(gameId);
    HandHistory.clearRecorder(gameId);
  }
}

/**
 * @param {Record<string, UserType>} users
 * @param {Map<Id, Game>} games
 * @param {{ isReady: () => boolean }} engine
 * @param {BroadcastHandler} broadcast - Receives the hands that ending a table records
 * @returns {import('./http-routes.js').Route[]}
 */
export function createBotRoutes(users, games, engine, broadcast) {
  return [
    {
      method: "POST",
      path: "/api/learn/bots",
      handler: ({ req, res, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        if (!engine.isReady()) {
          throw new HttpError(503, "The bots are not available right now");
        }
        endBotTables(games, user.id, broadcast);
        const game = createBotTable(Player.fromUser(user));
        games.set(game.id, game);
        log.context.game = { type: "bots", id: game.id };
        respondWithJson(
          res,
          /** @satisfies {import('./game-routes.js').CreatedGameResponse<"bots">} */ ({
            id: game.id,
            type: "bots",
          }),
        );
      },
    },
    {
      method: "DELETE",
      path: "/api/learn/bots",
      handler: ({ req, res, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        endBotTables(games, user.id, broadcast);
        respondWithJson(res, {});
      },
    },
    {
      method: "GET",
      path: BOT_RANGE_ROUTE,
      handler: ({ req, res, match, log }) => {
        const user = getOrCreateUser(req, res, users, log);
        const game = games.get(/** @type {Id} */ (match?.[1]));
        const target = seatIndex(Number(match?.[2]));
        if (!game || game.kind !== "bots" || !isBotTableLearner(game, user.id))
          throw new HttpError(404, "Bot table not found");
        const learner = PokerGame.findPlayerSeatIndex(game, user);
        if (!canInspectBotRange(game, target, learner))
          throw new HttpError(409, "No expected range for this seat");
        log.context.game = { type: "bots", id: game.id, seat: target };
        respondWithJson(
          res,
          estimateBotOpponentRange(
            game,
            target,
            /** @type {import('./poker/seat-index.js').SeatIndex} */ (learner),
          ),
        );
      },
    },
  ];
}
