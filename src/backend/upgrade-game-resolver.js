import { recoverGameFromHistory } from "./poker/recovery.js";
import { loadSavedGame } from "./poker/saved-game.js";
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
 * The table's save, or nothing when it has none it can use, so that its
 * history rebuilds it.
 * @param {Id} gameId
 * @returns {Game | undefined}
 */
function loadUsableSave(gameId) {
  try {
    return loadSavedGame(gameId);
  } catch (err) {
    logger.error("saved game refused", {
      game: { tableId: gameId },
      error: { message: err.message },
    });
    return undefined;
  }
}

/**
 * @param {Id} gameId
 * @returns {Promise<Game | undefined>}
 */
async function recoverGame(gameId) {
  return loadUsableSave(gameId) ?? (await recoverGameFromHistory(gameId));
}

/**
 * @param {Id} gameId
 * @returns {Promise<Game | undefined>}
 */
function restoreGame(gameId) {
  return recoverGame(gameId).catch((err) => {
    logger.error("game recovery failed", {
      game: { tableId: gameId },
      error: { message: err.message },
    });
    return undefined;
  });
}

/**
 * The game, from memory or else restored from its save or its history, and
 * kept in memory.
 * @param {Map<Id, Game>} games
 * @param {Id} gameId
 * @returns {Promise<Game | undefined>}
 */
export async function bringBackGame(games, gameId) {
  const existingGame = games.get(gameId);
  if (existingGame) return existingGame;

  const recoveredGame = await restoreGame(gameId);
  const installedGame = games.get(gameId);
  if (installedGame) return installedGame;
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
    const game = await bringBackGame(games, gameId);
    return game && isOpenTo(game, user) ? game : undefined;
  };
}
