import { loadSavedGame } from "./poker/saved-game.js";
import { ABANDONED_SAVE_MS } from "./abandoned-saves.js";
import { handHistoryChangedAt } from "./poker/hand-history/io.js";
import { isBotTableLearner } from "./bot-table.js";
import * as logger from "./logger.js";

/**
 * @typedef {import('./user.js').User} User
 * @typedef {import('./poker/game.js').Game} Game
 * @typedef {import('./id.js').Id} Id
 */

/**
 * A bot table is private to its learner.
 * @param {Game} game
 * @param {User} user
 * @returns {boolean}
 */
function isOpenTo(game, user) {
  return game.kind !== "bots" || isBotTableLearner(game, user.id);
}

/**
 * A table saves after every hand it records, so one that recorded a hand
 * within the time a save outlasts must still have its save.
 * @param {Id} gameId
 */
function hasLostItsSave(gameId) {
  const changedAt = handHistoryChangedAt(gameId);
  return changedAt !== undefined && Date.now() - changedAt < ABANDONED_SAVE_MS;
}

/**
 * The table as it was saved after its last hand. A table that has lost its
 * save has lost its seats and stacks; one abandoned has none to lose.
 * @param {Id} gameId
 * @returns {Game | undefined}
 */
function restoreGame(gameId) {
  try {
    const game = loadSavedGame(gameId);
    if (!game && hasLostItsSave(gameId)) {
      logger.error("saved game missing", { game: { tableId: gameId } });
    }
    return game;
  } catch (err) {
    logger.error("saved game refused", {
      game: { tableId: gameId },
      error: { message: err.message },
    });
    return undefined;
  }
}

/**
 * The game, from memory or else restored from its save, and kept in memory.
 * @param {Map<Id, Game>} games
 * @param {Id} gameId
 * @returns {Game | undefined}
 */
export function bringBackGame(games, gameId) {
  const existingGame = games.get(gameId);
  if (existingGame) return existingGame;

  const recoveredGame = restoreGame(gameId);
  if (!recoveredGame) return undefined;

  games.set(gameId, recoveredGame);
  logger.info("game restored", {
    game: {
      id: gameId,
      handNumber: recoveredGame.handNumber,
      tournament: !!recoveredGame.tournament,
    },
  });
  return recoveredGame;
}

/**
 * @param {Map<Id, Game>} games
 * @returns {(user: User, gameId: Id) => Promise<Game | undefined>}
 */
export function createUpgradeGameResolver(games) {
  return async (user, gameId) => {
    const game = bringBackGame(games, gameId);
    return game && isOpenTo(game, user) ? game : undefined;
  };
}
