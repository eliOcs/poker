import { describe, it } from "node:test";
import assert from "node:assert";
import http from "node:http";
import { WebSocket } from "ws";
import { createWebSocketServer } from "../../src/backend/ws-server.js";
import { createRateLimiter } from "../../src/backend/rate-limit.js";
import { createTestGame } from "./poker/test-helpers.js";
import { WS_CLOSE_GAME_NOT_FOUND } from "../../src/shared/ws-close-codes.js";

/**
 * @param {Partial<import('../../src/backend/ws-server.js').WebSocketServerParams>} overrides
 * @param {(port: number) => Promise<void>} run
 */
async function withWsServer(overrides, run) {
  const server = http.createServer();
  const { wss } = createWebSocketServer({
    server,
    users: {},
    loadUser: () => undefined,
    games: new Map(),
    clientConnections: new Map(),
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
    await run(address.port);
  } finally {
    wss.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * @param {string} url
 * @param {string} [cookie]
 * @returns {Promise<{ code?: number, messages: unknown[], unexpectedStatus?: number }>}
 */
function observeWebSocketConnection(url, cookie) {
  return new Promise((resolve, reject) => {
    const messages = [];
    const ws = new WebSocket(url, {
      headers: cookie ? { cookie } : {},
    });
    ws.on("unexpected-response", (_req, res) => {
      resolve({ unexpectedStatus: res.statusCode, messages });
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
        assert.strictEqual(result.messages.length, 1);
      },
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
});
