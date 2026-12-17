import { describe, it } from "node:test";
import assert from "node:assert";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import { finishCollectBets } from "../../src/backend/poker/game-flow.js";
import playerView from "../../src/backend/poker/player-view.js";
import { createBotRoutes } from "../../src/backend/bot-routes.js";
import { findActiveGamePath } from "../../src/backend/game-routes.js";
import { HttpError } from "../../src/backend/http-error.js";
import { act, dealtTable } from "./bot-table-harness.js";
import { seatView } from "./poker/test-helpers.js";

const USER = { id: "learner1", name: "Alex", settings: {} };
const OTHER = { id: "learner2", name: "Sam", settings: {} };
const USERS = { [USER.id]: USER, [OTHER.id]: OTHER };

/**
 * Calls the bot table route as a user, the way the browser does.
 * @param {"POST"|"DELETE"|"GET"} method
 * @param {Map<string, any>} games
 * @param {{ isReady: () => boolean }} engine
 * @param {{ id: string }} [user]
 * @param {string} [path]
 */
function callBotRoute(method, games, engine, user = USER, path) {
  const route = createBotRoutes(USERS, games, engine, () => ({
    recipients: 0,
    maxPayloadBytes: 0,
  })).find((candidate) => candidate.method === method);
  /** @type {{ status?: number, body?: any }} */
  const response = {};
  const res = {
    setHeader() {},
    writeHead(status) {
      response.status = status;
    },
    end(body) {
      response.body = JSON.parse(body);
    },
  };
  route.handler({
    req: { headers: { cookie: `phg=${user.id}` } },
    res,
    match: path ? path.match(route.path) : undefined,
    log: { context: {} },
  });
  return response;
}

/**
 * @param {Map<string, any>} games
 * @param {{ isReady: () => boolean }} engine
 * @param {{ id: string }} [user]
 */
function openBotTable(games, engine, user) {
  return callBotRoute("POST", games, engine, user);
}

describe("bot routes", () => {
  it("opens a private table for the learner", () => {
    const games = new Map();

    const response = openBotTable(games, { isReady: () => true });

    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body.type, "bots");
    const game = games.get(response.body.id);
    assert.strictEqual(game.kind, "bots");
    assert.deepStrictEqual(seatView(game, 0).player, {
      id: USER.id,
      name: "Alex",
    });
    PokerGame.stopGameTick(game);
  });

  it("keeps one table per learner", () => {
    const games = new Map();
    const engine = { isReady: () => true };

    const first = openBotTable(games, engine).body.id;
    const second = openBotTable(games, engine).body.id;

    assert.deepStrictEqual([...games.keys()], [second]);
    assert.notStrictEqual(first, second);
  });

  it("ends the learner's table when they leave, and nobody else's", () => {
    const games = new Map();
    const engine = { isReady: () => true };
    openBotTable(games, engine);
    const other = openBotTable(games, engine, OTHER).body.id;

    const response = callBotRoute("DELETE", games, engine);

    assert.strictEqual(response.status, 200);
    assert.deepStrictEqual([...games.keys()], [other]);
    PokerGame.stopGameTick(games.get(other));
  });

  it("refuses while the engine is not ready", () => {
    const games = new Map();

    assert.throws(
      () => openBotTable(games, { isReady: () => false }),
      (err) => err instanceof HttpError && err.status === 503,
    );
    assert.strictEqual(games.size, 0);
  });

  it("never sends the learner back to a bot table", () => {
    const games = new Map();
    openBotTable(games, { isReady: () => true });

    assert.strictEqual(findActiveGamePath(games, USER.id), undefined);
  });

  it("serves an active bot's expected range only to the table's learner without leaking opponent cards", () => {
    const game = dealtTable();
    game.seats[0].cards = ["As", "Kd"];
    const cash = PokerGame.create({
      seats: 6,
      blinds: { ante: 0, small: 50, big: 100 },
    });
    const games = new Map([
      [game.id, game],
      [cash.id, cash],
    ]);
    const get = (id, seat, user = USER) =>
      callBotRoute(
        "GET",
        games,
        { isReady: () => true },
        user,
        `/api/learn/bots/${id}/seats/${seat}/range`,
      );
    assert.strictEqual(
      playerView(game, USER).seats[3].canInspectRange,
      undefined,
    );
    for (const [id, seat, user, status] of [
      ["missing", 3, USER, 404],
      [cash.id, 3, USER, 404],
      [game.id, 3, OTHER, 404],
      [game.id, 0, USER, 409],
      [game.id, 3, USER, 409],
    ])
      assert.throws(
        () => get(id, seat, user),
        (e) => e instanceof HttpError && e.status === status,
      );
    act(game, "raise", { amount: 250 });
    act(game, "fold");
    const after = playerView(game, USER);
    assert.deepStrictEqual(
      [after.seats[3].canInspectRange, after.seats[4].canInspectRange],
      [true, undefined],
    );
    game.seats[3].cards = ["7c", "2d"];
    const preflop = get(game.id, 3).body;
    game.seats[3].cards = ["Ah", "Ac"];
    assert.deepStrictEqual(preflop, get(game.id, 3).body);
    assert.strictEqual(preflop.position, "UTG");
    assert.strictEqual(preflop.street, "preflop");
    assert.deepStrictEqual(preflop.actions, [
      { street: "preflop", action: "raise", amount: 250 },
    ]);
    assert.strictEqual(Object.keys(preflop.hands).length, 169);
    assert.ok(
      Math.abs(
        Object.values(preflop.hands).reduce((s, h) => s + h.probability, 0) -
          100,
      ) < 0.01,
    );
    assert.strictEqual(preflop.hands["72o"].probability, 0);
    assert.strictEqual(preflop.hands.AA.combinations, 3);
    assert.strictEqual(preflop.hands.AA.blockedCombinations, 3);
    assert.strictEqual(preflop.hands.AA.combos, undefined);
    assert.ok(preflop.hands.AA.probability > 0);
    for (const a of ["fold", "call", "fold", "fold"]) act(game, a);
    finishCollectBets(game);
    game.board.cards = ["Ah", "7h", "2d"];
    act(game, "bet", { amount: 300 });
    const flop = get(game.id, 3).body;
    assert.strictEqual(flop.street, "flop");
    const khqh = flop.hands.KQs.combos.find(
      (c) => c.cards[0] === "Kh" && c.cards[1] === "Qh",
    );
    const ksqs = flop.hands.KQs.combos.find(
      (c) => c.cards[0] === "Ks" && c.cards[1] === "Qs",
    );
    assert.ok(khqh.probability > ksqs.probability);
    act(game, "call");
    finishCollectBets(game);
    game.board.cards = ["Ah", "7h", "2d", "Ac"];
    act(game, "check");
    act(game, "check");
    finishCollectBets(game);
    game.board.cards = ["Ah", "7h", "2d", "Ac", "Ad"];
    assert.strictEqual(playerView(game, USER).seats[3].canInspectRange, true);
    const riverBefore = get(game.id, 3).body;
    assert.strictEqual(riverBefore.hands.AA.combinations, 0);
    assert.strictEqual(riverBefore.hands.AA.blockedCombinations, 6);
    assert.strictEqual(riverBefore.hands.AA.combos, undefined);
    act(game, "allIn");
    const river = get(game.id, 3).body;
    assert.strictEqual(river.street, "river");
    assert.deepStrictEqual(river.actions, [
      { street: "preflop", action: "raise", amount: 250 },
      { street: "flop", action: "bet", amount: 300 },
      { street: "turn", action: "check" },
      { street: "river", action: "bet", amount: 9450, isAllIn: true },
    ]);
    assert.ok(river.hands.KK.probability > riverBefore.hands.KK.probability);
    HandHistory.clearRecorder(game.id);
  });
});
