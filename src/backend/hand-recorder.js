import * as HandHistory from "./poker/hand-history/index.js";
import * as Store from "./store.js";
import * as logger from "./logger.js";
import { findBot } from "./bot-roster.js";
import { saveGame } from "./poker/saved-game.js";

/**
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./poker/game.js').BroadcastMessage} BroadcastMessage
 */

/** @param {Game} game */
function saveWrittenHand(game) {
  try {
    saveGame(game);
  } catch (err) {
    logger.error("game save failed", { err, game: { tableId: game.id } });
  }
}

/**
 * @param {(message: Extract<BroadcastMessage, { type: "history" }>) => unknown} broadcast
 * @returns {(game: Game, handNumber: number, hand: import("./poker/hand-history/index.js").OHHHand) => void}
 */
export function createHandRecorder(broadcast) {
  return (game, handNumber, hand) => {
    try {
      HandHistory.persistHand(game.id, hand);
      saveWrittenHand(game);
      // Bots are not users: nobody looks up the tables they played.
      const players = hand.players.filter((player) => !findBot(player.id));
      const tableEntries = players.map((player) => ({
        playerId: player.id,
        tableId: game.id,
        ...(game.kind === "mtt" ? { tournamentId: game.tournamentId } : {}),
        lastHandNumber: handNumber,
        lastPlayedAt: hand.start_date_utc,
      }));
      const tournamentEntries =
        game.kind === "mtt"
          ? players.map((player) => ({
              playerId: player.id,
              tournamentId: game.tournamentId,
              lastTableId: game.id,
              lastHandNumber: handNumber,
              lastPlayedAt: hand.start_date_utc,
            }))
          : [];
      Store.recordHandActivity(tableEntries, tournamentEntries);
      broadcast({
        type: "history",
        gameId: game.id,
        event: "handRecorded",
        handNumber,
      });
    } catch (err) {
      logger.error("hand finalization failed", {
        err,
        game: { tableId: game.id },
      });
    }
  };
}
