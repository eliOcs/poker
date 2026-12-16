import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import http from "node:http";
import { WebSocket } from "ws";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  createWebSocketServer,
  createHeartbeatTimeoutLogger,
} from "../../src/backend/ws-server.js";
import { createRateLimiter } from "../../src/backend/rate-limit.js";
import { createGameBroadcaster } from "../../src/backend/game-broadcast.js";
import { createUpgradeGameResolver } from "../../src/backend/upgrade-game-resolver.js";
import { createMttContext, createUser } from "./mtt-test-context.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { createTestGame, seatView } from "./poker/test-helpers.js";
import { WS_CLOSE_GAME_NOT_FOUND } from "../../src/shared/ws-close-codes.js";
import { MAX_VOICE_CLIP_BYTES } from "../../src/shared/voice-clip.js";

/**
 * @param {Partial<import('../../src/backend/ws-server.js').WebSocketServerParams>} overrides
 * @param {(port: number, wss: import("ws").WebSocketServer) => Promise<void>} run
 */
async function withWsServer(overrides, run) {
  const server = http.createServer();
  const clientConnections = overrides.clientConnections ?? new Map();
  const { wss } = createWebSocketServer({
    server,
    users: {},
    loadUser: () => undefined,
    games: new Map(),
    clientConnections,
    actionRateLimiter: createRateLimiter({
      maxActions: 100,
      blockDurationMs: 1000,
    }),
    getRequestRateLimitKey: () => "test",
    resolveGameForUpgrade: async () => undefined,
    broadcastGameMessage: () => ({ recipients: 0, maxPayloadBytes: 0 }),
    broadcastGameStateMessage: () => {},
    buildTournamentStateMessage: () => undefined,
    ...overrides,
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = /** @type {import('net').AddressInfo} */ (server.address());
  try {
    await run(address.port, wss);
  } finally {
    wss.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * @param {string} url
 * @param {string} [cookie]
 * @returns {Promise<{ code?: number, messages: unknown[], unexpectedStatus?: number, retryAfter?: string }>}
 */
function observeWebSocketConnection(url, cookie) {
  return new Promise((resolve, reject) => {
    const messages = [];
    const ws = new WebSocket(url, {
      headers: cookie ? { cookie } : {},
    });
    ws.on("unexpected-response", (_req, res) => {
      resolve({
        unexpectedStatus: res.statusCode,
        retryAfter: res.headers["retry-after"],
        messages,
      });
    });
    ws.on("message", (data) => {
      messages.push(JSON.parse(data.toString("utf8")));
      ws.close();
    });
    ws.on("close", (code) => {
      resolve({ code, messages });
    });
    ws.on("error", (err) => {
      if (!err.message.includes("Unexpected server response")) reject(err);
    });
  });
}

/**
 * @param {string} url
 * @param {string} cookie
 * @param {number} count
 * @returns {Promise<Record<string, unknown>[]>}
 */
function firstMessages(url, cookie, count) {
  return new Promise((resolve, reject) => {
    /** @type {Record<string, unknown>[]} */
    const messages = [];
    const ws = new WebSocket(url, { headers: { cookie } });
    ws.on("message", (data) => {
      messages.push(JSON.parse(data.toString("utf8")));
      if (messages.length === count) {
        resolve(messages);
        ws.terminate();
      }
    });
    ws.on("close", () => reject(new Error(`closed after ${messages.length}`)));
    ws.on("error", reject);
  });
}

describe("ws-server", () => {
  it("closes with WS_CLOSE_GAME_NOT_FOUND when an authenticated player opens a missing game", async () => {
    const user = { id: "u1", name: "Alice", settings: {} };
    await withWsServer(
      {
        users: { [user.id]: user },
        resolveGameForUpgrade: async () => undefined,
      },
      async (port) => {
        const result = await observeWebSocketConnection(
          `ws://127.0.0.1:${port}/learn/bots/missing1`,
          `phg=${user.id}`,
        );
        assert.strictEqual(result.code, WS_CLOSE_GAME_NOT_FOUND);
        assert.deepStrictEqual(result.messages, []);
      },
    );
  });

  it("loads an uncached user from storage during WebSocket reconnect", async () => {
    const user = { id: "u1", name: "Alice", settings: {} };
    const game = createTestGame({ seats: 2 });
    game.id = "table1";

    await withWsServer(
      {
        users: {},
        loadUser: (id) => (id === user.id ? user : undefined),
        games: new Map([[game.id, game]]),
        resolveGameForUpgrade: async (resolvedUser, gameId) =>
          resolvedUser?.id === user.id && gameId === game.id ? game : undefined,
      },
      async (port) => {
        const result = await observeWebSocketConnection(
          `ws://127.0.0.1:${port}/cash/${game.id}`,
          `phg=${user.id}`,
        );
        assert.deepStrictEqual(
          result.messages.map((message) => message.type),
          [undefined, "tableLog"],
        );
      },
    );
  });

  it("drops only the connection that sends a message too long", async (t) => {
    const warnings = t.mock.method(console, "warn", () => {});
    const user = { id: "u1", name: "Alice", settings: {} };
    const game = createTestGame({ seats: 2 });

    await withWsServer(
      {
        users: { [user.id]: user },
        games: new Map([[game.id, game]]),
        resolveGameForUpgrade: async () => game,
      },
      async (port) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/cash/${game.id}`, {
          headers: { cookie: `phg=${user.id}` },
        });
        await once(ws, "open");
        ws.send(new Uint8Array(MAX_VOICE_CLIP_BYTES + 1));
        const [code] = await once(ws, "close");

        assert.strictEqual(code, 1009);
      },
    );
    assert.match(
      String(warnings.mock.calls[0]?.arguments[0]),
      /ws error.*Max payload size exceeded/,
    );
  });

  it("rejects unauthenticated upgrades with 401", async () => {
    await withWsServer({}, async (port) => {
      const result = await observeWebSocketConnection(
        `ws://127.0.0.1:${port}/learn/bots/table1`,
      );
      assert.strictEqual(result.unexpectedStatus, 401);
    });
  });

  const user = { id: "u1", name: "Alice", settings: {} };

  it("refuses an upgrade over the rate limit, saying when to retry", async () => {
    await withWsServer(
      {
        actionRateLimiter: createRateLimiter({
          maxActions: 1,
          windowMs: 7000,
        }),
      },
      async (port) => {
        const url = `ws://127.0.0.1:${port}/cash/table1`;
        const first = await observeWebSocketConnection(url);
        const second = await observeWebSocketConnection(url);

        assert.strictEqual(first.unexpectedStatus, 401);
        assert.strictEqual(second.unexpectedStatus, 429);
        assert.strictEqual(second.retryAfter, "7");
      },
    );
  });

  it("refuses an upgrade to a page that is not a live table", async () => {
    await withWsServer({ users: { [user.id]: user } }, async (port) => {
      const result = await observeWebSocketConnection(
        `ws://127.0.0.1:${port}/history/table1`,
        `phg=${user.id}`,
      );
      assert.strictEqual(result.unexpectedStatus, 401);
    });
  });

  it("answers 500 when opening the table fails", async (t) => {
    t.mock.method(console, "error", () => {});
    await withWsServer(
      {
        users: { [user.id]: user },
        resolveGameForUpgrade: async () => {
          throw new Error("history unreadable");
        },
      },
      async (port) => {
        const result = await observeWebSocketConnection(
          `ws://127.0.0.1:${port}/cash/table1`,
          `phg=${user.id}`,
        );
        assert.strictEqual(result.unexpectedStatus, 500);
      },
    );
  });

  it("closes a lobby for a tournament that does not exist", async () => {
    await withWsServer({ users: { [user.id]: user } }, async (port) => {
      const result = await observeWebSocketConnection(
        `ws://127.0.0.1:${port}/mtt/missing`,
        `phg=${user.id}`,
      );
      assert.strictEqual(result.code, WS_CLOSE_GAME_NOT_FOUND);
    });
  });

  it("leaves seats alone when sockets close after shutdown forgot them", async () => {
    const game = createTestGame({ seats: 2 });
    game.id = "table1";
    game.seats[0] = Seat.occupied({ id: user.id, name: "Alice" }, 1000);
    const clientConnections = new Map();
    await withWsServer(
      {
        users: { [user.id]: user },
        games: new Map([[game.id, game]]),
        clientConnections,
        resolveGameForUpgrade: async () => game,
      },
      async (port, wss) => {
        const connected = once(wss, "connection");
        const client = new WebSocket(`ws://127.0.0.1:${port}/cash/table1`, {
          headers: { cookie: `phg=${user.id}` },
        });
        const [serverSocket] = await connected;
        await once(client, "open");
        clientConnections.clear();

        client.close();
        await once(serverSocket, "close");

        assert.strictEqual(seatView(game, 0).disconnected, false);
      },
    );
  });

  it("logs the connection a heartbeat dropped", (t) => {
    const warnings = t.mock.method(console, "warn", () => {});
    const ws = /** @type {import("ws").WebSocket} */ ({});

    createHeartbeatTimeoutLogger(new Map([[ws, { user, gameId: "table1" }]]))(
      ws,
    );

    assert.match(
      String(warnings.mock.calls[0]?.arguments[0]),
      /ws heartbeat timeout.*table1/,
    );
  });

  it("logs a heartbeat dropping a socket closed at upgrade", (t) => {
    const warnings = t.mock.method(console, "warn", () => {});
    const ws = new WebSocket(null, undefined, {});

    createHeartbeatTimeoutLogger(new Map())(ws);

    assert.match(
      String(warnings.mock.calls[0]?.arguments[0]),
      /ws heartbeat timeout/,
    );
  });

  describe("with a running tournament", () => {
    const ctx = createMttContext();
    const alice = createUser("alice", "Alice");
    /** @type {string} */
    let tournamentId;
    /** @type {import("../../src/backend/poker/game.js").Game} */
    let table;

    beforeEach(() => {
      ctx.setup();
      tournamentId = ctx.manager.createTournament({
        owner: alice,
        buyIn: 500,
        tableSize: 6,
      });
      ctx.manager.registerPlayer(tournamentId, createUser("bob"));
      ctx.manager.startTournament(tournamentId, alice.id);
      table = /** @type {import("../../src/backend/poker/game.js").Game} */ (
        ctx.games.get(
          /** @type {string} */ (
            ctx.manager.getTournamentView(tournamentId, alice.id).currentPlayer
              .tableId
          ),
        )
      );
    });

    afterEach(() => {
      for (const game of ctx.games.values()) PokerGame.stopGameTick(game);
      ctx.teardown();
    });

    /** @param {Partial<import('../../src/backend/ws-server.js').WebSocketServerParams>} overrides */
    function tournamentServer(overrides = {}) {
      const clientConnections = new Map();
      const { buildTournamentStateMessage } = createGameBroadcaster(
        ctx.games,
        clientConnections,
        {
          getTournamentView: ctx.manager.getTournamentView,
          findTournamentView: ctx.manager.findTournamentView,
        },
      );
      return {
        users: { [alice.id]: alice },
        games: ctx.games,
        clientConnections,
        buildTournamentStateMessage,
        ...overrides,
      };
    }

    it("sends a tournament lobby its state and connects the player at its tables", async () => {
      const seatIndex = table.seats.findIndex(
        (seat) => !seat.empty && seat.player.id === alice.id,
      );
      const seat =
        /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
          table.seats[seatIndex]
        );
      seat.disconnected = true;

      await withWsServer(tournamentServer(), async (port) => {
        const result = await observeWebSocketConnection(
          `ws://127.0.0.1:${port}/mtt/${tournamentId}`,
          `phg=${alice.id}`,
        );

        assert.deepStrictEqual(result.messages, [
          {
            type: "tournamentState",
            tournament: JSON.parse(
              JSON.stringify(
                ctx.manager.getTournamentView(tournamentId, alice.id),
              ),
            ),
          },
        ]);
        assert.strictEqual(seatView(table, seatIndex).disconnected, false);
      });
    });

    it("opens a tournament table with both its table and its tournament", async () => {
      const server = tournamentServer({
        resolveGameForUpgrade: createUpgradeGameResolver(ctx.games),
      });
      await withWsServer(server, async (port) => {
        const messages = await firstMessages(
          `ws://127.0.0.1:${port}/mtt/${tournamentId}/tables/${table.id}`,
          `phg=${alice.id}`,
          2,
        );

        const [lobby, view] = messages;
        const seats =
          /** @type {{ isCurrentPlayer?: boolean, player?: { id: string } }[]} */ (
            view?.seats
          );
        assert.strictEqual(lobby?.type, "tournamentState");
        assert.strictEqual(
          seats.find((seat) => seat.isCurrentPlayer)?.player?.id,
          alice.id,
        );
        for (let i = 0; i < 100 && server.clientConnections.size > 0; i++) {
          await delay(10);
        }
      });
    });
  });
});
