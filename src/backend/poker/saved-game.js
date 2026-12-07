import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { getDataDir } from "./hand-history/io.js";
import * as Actions from "./actions.js";
import { clearTable } from "./game-hand-lifecycle.js";
import * as Seat from "./seat.js";
import * as logger from "../logger.js";

/**
 * @typedef {import('./game.js').Game} Game
 * @typedef {import('../id.js').Id} Id
 */

/** Raise it when a saved game no longer fits the code that loads it. */
export const SAVED_GAME_VERSION = 1;

/** Timers and the open hand log belong to the process that made them. */
const PROCESS_KEYS = new Set(["tickTimer", "turnTimer", "handLog"]);

/** @param {Id} gameId */
function savedGamePath(gameId) {
  return `${getDataDir()}/${gameId}.game.json`;
}

/**
 * Whether the game can be saved as it is: no hand is being played or still
 * waits to be recorded.
 * @param {Game} game
 */
function isBetweenHands(game) {
  return game.hand.phase === "waiting" && game.pendingHandHistory === undefined;
}

/**
 * The game as its save holds it: without what belongs to this process, a
 * hand counting down, or the finished hand, which its history keeps. A
 * running MTT is not restored, so its tables have none.
 * @param {Game} game
 * @returns {string | undefined}
 */
function snapshotGame(game) {
  if (game.kind === "mtt") return;
  const copy = /** @type {Game} */ (
    JSON.parse(
      JSON.stringify(game, (key, value) =>
        PROCESS_KEYS.has(key) ? undefined : value,
      ),
    )
  );
  delete copy.countdown;
  clearTable(copy);
  copy.deck = [];
  for (const seat of copy.seats) {
    if (!seat.empty) Seat.resetForNewHand(seat);
  }
  return JSON.stringify({ version: SAVED_GAME_VERSION, game: copy });
}

/**
 * Replaces the table's save with a snapshot. The previous save goes first:
 * should the write fail, the table is lost, and logged as missing when it is
 * next asked for, rather than restored as it was some hands before.
 * @param {Id} gameId
 * @param {string} snapshot
 */
function writeSavedGame(gameId, snapshot) {
  const filePath = savedGamePath(gameId);
  rmSync(filePath, { force: true });
  mkdirSync(getDataDir(), { recursive: true });
  writeFileSync(`${filePath}.tmp`, snapshot, "utf8");
  renameSync(`${filePath}.tmp`, filePath);
}

/** @param {Game} game */
export function saveGame(game) {
  const snapshot = snapshotGame(game);
  if (snapshot) writeSavedGame(game.id, snapshot);
}

/**
 * The game as it was saved after its last hand.
 * @param {Id} gameId
 * @returns {Game | undefined}
 */
export function readSavedGame(gameId) {
  const filePath = savedGamePath(gameId);
  if (!existsSync(filePath)) return;
  const saved = JSON.parse(readFileSync(filePath, "utf8"));
  if (saved?.version !== SAVED_GAME_VERSION || saved.game?.id !== gameId) {
    throw new Error(`saved game ${gameId} does not fit this version`);
  }
  return saved.game;
}

/**
 * The game as it was last saved, with nobody connected to it yet. A bot
 * table deals on, as its bots wait for nobody; any other table waits for its
 * players to start the next hand.
 * @param {Id} gameId
 * @returns {Game | undefined}
 */
export function loadSavedGame(gameId) {
  const game = readSavedGame(gameId);
  if (!game) return;
  for (const seat of game.seats) {
    if (!seat.empty) seat.disconnected = !seat.player.bot;
  }
  if (game.kind === "bots") Actions.start(game);
  return game;
}

/**
 * Brings the table's save in line with a change made to the table in memory.
 * Between hands the table is saved as it is. In the middle of a hand, which
 * reaches the save only once it is recorded, the change is made to the save.
 * @param {Game} game
 * @param {(saved: Game) => void} change
 */
export function resaveGame(game, change) {
  try {
    if (isBetweenHands(game)) {
      saveGame(game);
      return;
    }
    const saved = readSavedGame(game.id);
    if (!saved) return;
    change(saved);
    writeSavedGame(
      game.id,
      JSON.stringify({ version: SAVED_GAME_VERSION, game: saved }),
    );
  } catch (err) {
    logger.error("game save failed", { err, game: { tableId: game.id } });
  }
}

/** @param {Game} game */
export function saveLeavingMemory(game) {
  if (game.kind === "mtt") return;
  if (!isBetweenHands(game)) {
    logger.warn("hand in progress lost", {
      game: { tableId: game.id, handNumber: game.handNumber },
    });
    return;
  }
  try {
    saveGame(game);
  } catch (err) {
    logger.error("game save failed", { err, game: { tableId: game.id } });
  }
}
