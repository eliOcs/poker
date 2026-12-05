import assert from "node:assert";
import * as PokerGame from "../../src/backend/poker/game.js";
import { openTurn } from "../../src/backend/poker/game-flow.js";
import { processPokerAction } from "../../src/backend/websocket-handler.js";
import {
  createBotDriver,
  createBotTable,
} from "../../src/backend/bot-table.js";
import { spectatorView } from "./poker/test-helpers.js";

export const LEARNER = { id: "learner1", name: "Alex" };

/** A table with the button on the learner, so seats 3, 4 and 5 act first. */
export function dealtTable() {
  const game = createBotTable(LEARNER);
  delete game.countdown;
  game.button = 0;
  PokerGame.startHand(game);
  return game;
}

/**
 * @param {import('../../src/backend/poker/game.js').Game} game
 * @param {string} action
 * @param {Record<string, unknown>} [args]
 */
export function act(game, action, args = {}) {
  openTurn(game);
  const seat = spectatorView(game).hand.actingSeat;
  const player = /** @type {any} */ (game.seats[seat]).player;
  processPokerAction(game, player, action, { seat, ...args });
}

/** @type {Map<string, import('../../src/backend/poker/game.js').Game>[]} */
export const drivenTables = [];

/**
 * @param {import('node:test').TestContext} t
 * @param {import('../../src/backend/bot-engine.js').BotEngine['decide']} decide
 * @param {import('../../src/backend/poker/game.js').Game} game
 */
export function drivenTable(t, decide, game) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const games = new Map([[game.id, game]]);
  drivenTables.push(games);
  /** @type {import('../../src/backend/bot-engine.js').EngineRequest[]} */
  const requests = [];
  /** @type {import('../../src/backend/bot-engine.js').BotEngine} */
  const engine = {
    isReady: () => true,
    decide: (request) => {
      requests.push(request);
      return decide(request);
    },
    close: () => {},
  };
  /** @type {(gameId: string) => void} */
  let driveBots = () => {};
  /** @param {import('../../src/backend/poker/game.js').BroadcastMessage} message */
  const broadcast = (message) => {
    if (message.type === "gameState") driveBots(message.gameId);
    return { recipients: 0, maxPayloadBytes: 0 };
  };
  driveBots = createBotDriver({ engine, games, broadcast });
  /** @param {string} gameId */
  const drive = (gameId) => {
    broadcast({ type: "gameState", gameId });
    PokerGame.ensureGameTick(game, broadcast);
  };
  /**
   * @param {() => boolean} condition
   * @param {{ seconds?: number }} [options] - how much table time to allow
   */
  const waitFor = async (condition, { seconds = 10 } = {}) => {
    for (let i = 0; i < seconds * 10 && !condition(); i += 1) {
      await settleEngineAnswers();
      t.mock.timers.tick(100);
    }
    assert.ok(condition(), "condition was never met");
  };
  return { games, requests, drive, waitFor };
}

export async function settleEngineAnswers() {
  for (let i = 0; i < 5; i += 1) await new Promise(setImmediate);
}

/** Forgets every table driven so far, so that late engine answers find none. */
export function releaseDrivenTables() {
  for (const games of drivenTables.splice(0)) games.clear();
}
