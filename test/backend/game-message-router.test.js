import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { createGameMessageRouter } from "../../src/backend/game-message-router.js";
import { createHandRecorder } from "../../src/backend/hand-recorder.js";
import { createGameBroadcaster } from "../../src/backend/game-broadcast.js";
import {
  createBotDriver,
  createBotTable,
} from "../../src/backend/bot-table.js";
import { UNAVAILABLE_BOT_ENGINE } from "../../src/backend/bot-engine.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import * as Store from "../../src/backend/store.js";
import {
  createMttContext,
  createUser,
  entrantView,
} from "./mtt-test-context.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";

/** @typedef {import("../../src/backend/poker/game.js").Game} Game */

/** @param {Game} game */
function smallBlindFolds(game) {
  const [small, big] = game.seats.flatMap((seat) =>
    seat.empty ? [] : [seat.player.id],
  );
  assert.ok(small && big);
  game.handNumber = 1;
  HandHistory.startHand(game);
  HandHistory.recordBlind(game.id, small, "sb", 25);
  HandHistory.recordBlind(game.id, big, "bb", 50);
  HandHistory.recordAction(game.id, small, "fold");
  const historyHand = HandHistory.captureHand(
    game,
    [{ potAmount: 75, winners: [1], awards: [{ seat: 1, amount: 75 }] }],
    1,
  );
  HandHistory.clearRecorder(game.id);
  return /** @type {const} */ ({
    type: "handEnded",
    game,
    handNumber: 1,
    potResults: [],
    historyHand,
  });
}

describe("game message router", () => {
  const ctx = createMttContext();
  /** @type {string} */
  let dataDir;
  /** @type {Map<import("ws").WebSocket, import("../../src/backend/ws-json.js").ClientConn>} */
  let clientConnections;
  /** @type {WebSocketServer} */
  let wss;
  /** @type {ReturnType<typeof createGameMessageRouter>} */
  let route;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    ctx.setup();
    clientConnections = new Map();
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(wss, "listening");
    const { broadcastGameMessage } = createGameBroadcaster(
      ctx.games,
      clientConnections,
      {
        getTournamentView: ctx.manager.getTournamentView,
        findTournamentView: ctx.manager.findTournamentView,
      },
    );
    const driveBots = createBotDriver({
      engine: UNAVAILABLE_BOT_ENGINE,
      games: ctx.games,
      broadcast: (message) => route(message),
    });
    route = createGameMessageRouter({
      broadcast: broadcastGameMessage,
      recordHand: createHandRecorder(broadcastGameMessage),
      finishTournamentHand: (game) => {
        ctx.manager.handleHandFinalized(game);
      },
      driveBots,
    });
  });

  afterEach(async () => {
    for (const game of ctx.games.values()) PokerGame.stopGameTick(game);
    for (const client of wss.clients) client.terminate();
    wss.close();
    ctx.teardown();
    await rm(dataDir, { recursive: true, force: true });
    restoreDataDir();
  });

  /**
   * A client watching the table, as the server holds its connection.
   * @param {import("../../src/backend/id.js").Id} gameId
   * @returns {Promise<() => Promise<unknown>>} the next message it receives
   */
  async function watch(gameId) {
    const { port } = /** @type {import("node:net").AddressInfo} */ (
      wss.address()
    );
    const client = new WebSocket(`ws://127.0.0.1:${port}`);
    const [[socket]] = await Promise.all([
      once(wss, "connection"),
      once(client, "open"),
    ]);
    clientConnections.set(socket, { user: createUser("watcher"), gameId });
    return async () => {
      const [data] = await once(client, "message");
      return JSON.parse(String(data));
    };
  }

  it("records a finished hand and tells clients only that it was recorded", async () => {
    const game = PokerGame.create({ kind: "cash" });
    game.seats[0] = Seat.occupied({ id: "alice" }, 1000);
    game.seats[1] = Seat.occupied({ id: "bob" }, 1000);
    ctx.games.set(game.id, game);
    const nextMessage = await watch(game.id);

    const stats = route(smallBlindFolds(game));

    assert.deepEqual(await nextMessage(), {
      type: "history",
      event: "handRecorded",
      handNumber: 1,
    });
    assert.deepEqual(stats, { recipients: 0, maxPayloadBytes: 0 });
    assert.deepEqual(
      Store.listPlayerTables("alice").map((table) => table.tableId),
      [game.id],
    );
  });

  it("hands a finished tournament hand to its tournament", async () => {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner"),
      buyIn: 500,
      tableSize: 6,
      maxRebuys: 0,
    });
    for (const id of ["p2", "p3"]) {
      ctx.manager.registerPlayer(tournamentId, createUser(id));
    }
    ctx.manager.startTournament(tournamentId, "owner");
    const table = ctx.games.get(
      /** @type {string} */ (
        ctx.manager.getTournamentView(tournamentId, "owner").tables[0]?.tableId
      ),
    );
    assert.ok(table);
    const busted = table.seats.find(
      (seat) => !seat.empty && seat.player.id === "p3",
    );
    assert.ok(busted && !busted.empty);
    busted.stack = 0;
    busted.sittingOut = true;
    const nextMessage = await watch(table.id);

    route(smallBlindFolds(table));
    await nextMessage();

    assert.equal(
      entrantView(ctx.manager, tournamentId, "p3").status,
      "eliminated",
    );
  });

  it("starts a bot table's countdown before broadcasting its state", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const game = createBotTable({ id: "learner", name: "Alex" });
    delete game.countdown;
    ctx.games.set(game.id, game);
    const nextMessage = await watch(game.id);

    route({ type: "gameState", gameId: game.id });

    const view = await nextMessage();
    assert.ok(typeof view === "object" && view !== null && "countdown" in view);
    assert.equal(typeof view.countdown, "number");
  });

  it("broadcasts table talk as it was said", async () => {
    const game = PokerGame.create({ kind: "cash" });
    ctx.games.set(game.id, game);
    const nextMessage = await watch(game.id);

    route({
      type: "social",
      gameId: game.id,
      action: "chat",
      seat: 0,
      message: "hi",
    });

    assert.deepEqual(await nextMessage(), {
      type: "social",
      action: "chat",
      seat: 0,
      message: "hi",
    });
  });
});
