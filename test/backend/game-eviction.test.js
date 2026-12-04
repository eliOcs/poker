import { afterEach, describe, it } from "node:test";
import assert from "node:assert";
import {
  createInactiveGameEvictor,
  DEFAULT_EVICTION_INTERVAL_MS,
  DEFAULT_GAME_INACTIVITY_MS,
  getGameEvictionIntervalMs,
  getGameInactivityMs,
} from "../../src/backend/game-eviction.js";

/**
 * @returns {Map<import('ws').WebSocket, { user: { id: string }, gameId: string }>}
 */
function createClientConnections() {
  return new Map();
}

/**
 * Creates mock createLog/emitLog pair that records emitted logs.
 * @param {Array<{message: string, context: Record<string, unknown>}>} [emitted]
 */
function mockLogFns(emitted = []) {
  return {
    createLog(message) {
      return { level: "info", message, timestamp: Date.now(), context: {} };
    },
    emitLog(log) {
      emitted.push({
        message: log.message,
        context: { ...log.context },
      });
    },
  };
}

describe("game-eviction", () => {
  it("evicts a game after one hour with no movement and no clients", () => {
    const evictInactiveGames = createInactiveGameEvictor(60 * 60 * 1000);
    const game = { handNumber: 3, tickTimer: null };
    const games = new Map([["g1", game]]);
    const clientConnections = createClientConnections();
    const emitted = [];

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(emitted),
        now: 0,
      }),
      0,
    );
    assert.equal(games.size, 1);

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(emitted),
        now: 3_599_999,
      }),
      0,
    );
    assert.equal(games.size, 1);

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(emitted),
        now: 3_600_001,
      }),
      1,
    );
    assert.equal(games.size, 0);
    assert.equal(emitted.length, 3);
    assert.equal(emitted[2].message, "eviction_sweep");
    assert.equal(emitted[2].context.games.evictedCount, 1);
    assert.deepStrictEqual(emitted[2].context.games.evictedIds, ["g1"]);
  });

  it("resets inactivity timer when hand number changes", () => {
    const evictInactiveGames = createInactiveGameEvictor(60 * 60 * 1000);
    const game = { handNumber: 10, tickTimer: null };
    const games = new Map([["g1", game]]);
    const clientConnections = createClientConnections();

    evictInactiveGames({
      games,
      clientConnections,
      ...mockLogFns(),
      now: 0,
    });

    game.handNumber = 11;
    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(),
        now: 3_500_000,
      }),
      0,
    );

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(),
        now: 7_000_000,
      }),
      0,
    );
    assert.equal(games.size, 1);

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(),
        now: 7_100_001,
      }),
      1,
    );
    assert.equal(games.size, 0);
  });

  it("does not evict connected games and starts timer after disconnect", () => {
    const evictInactiveGames = createInactiveGameEvictor(60 * 60 * 1000);
    const game = { handNumber: 1, tickTimer: null };
    const games = new Map([["g1", game]]);
    const ws = /** @type {import('ws').WebSocket} */ ({});
    const clientConnections = createClientConnections();
    clientConnections.set(ws, { user: { id: "u1" }, gameId: "g1" });

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(),
        now: 0,
      }),
      0,
    );

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(),
        now: 10 * 60 * 60 * 1000,
      }),
      0,
    );
    assert.equal(games.size, 1);

    clientConnections.delete(ws);

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(),
        now: 10 * 60 * 60 * 1000 + 1_000,
      }),
      0,
    );

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(),
        now: 10 * 60 * 60 * 1000 + 3_600_001,
      }),
      1,
    );
    assert.equal(games.size, 0);
  });

  it("clears running tick timer before evicting", () => {
    const evictInactiveGames = createInactiveGameEvictor(60 * 60 * 1000);
    const game = { handNumber: 2, tickTimer: setInterval(() => {}, 1000) };
    const games = new Map([["g1", game]]);
    const clientConnections = createClientConnections();

    evictInactiveGames({
      games,
      clientConnections,
      ...mockLogFns(),
      now: 0,
    });

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections,
        ...mockLogFns(),
        now: 3_600_001,
      }),
      1,
    );
    assert.equal(game.tickTimer, null);
  });

  it("does not evict active MTT tables", () => {
    const evictInactiveGames = createInactiveGameEvictor(60 * 60 * 1000);
    const game = { kind: "mtt", handNumber: 2, tickTimer: null };
    const games = new Map([["g1", game]]);

    assert.equal(
      evictInactiveGames({
        games,
        clientConnections: createClientConnections(),
        ...mockLogFns(),
        now: 0,
      }),
      0,
    );
    assert.equal(
      evictInactiveGames({
        games,
        clientConnections: createClientConnections(),
        ...mockLogFns(),
        now: 24 * 60 * 60 * 1000,
      }),
      0,
    );
    assert.equal(games.size, 1);
  });

  it("starts a fresh idle timer for a table that left memory and came back", () => {
    const evictInactiveGames = createInactiveGameEvictor(60 * 60 * 1000);
    const game = { handNumber: 3, tickTimer: null };
    const games = new Map([["g1", game]]);
    /** @param {number} now */
    const sweep = (now) =>
      evictInactiveGames({
        games,
        clientConnections: createClientConnections(),
        ...mockLogFns(),
        now,
      });

    sweep(0);
    games.delete("g1");
    sweep(1);
    games.set("g1", game);

    assert.equal(sweep(3_600_001), 0);
    assert.equal(games.size, 1);
  });
});

describe("eviction timing", () => {
  const original = {
    inactivity: process.env.GAME_INACTIVITY_MS,
    interval: process.env.GAME_EVICTION_INTERVAL_MS,
  };

  afterEach(() => {
    for (const [name, value] of [
      ["GAME_INACTIVITY_MS", original.inactivity],
      ["GAME_EVICTION_INTERVAL_MS", original.interval],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("waits an hour by default", () => {
    delete process.env.GAME_INACTIVITY_MS;
    delete process.env.GAME_EVICTION_INTERVAL_MS;

    assert.equal(getGameInactivityMs(), DEFAULT_GAME_INACTIVITY_MS);
    assert.equal(getGameEvictionIntervalMs(), DEFAULT_EVICTION_INTERVAL_MS);
  });

  it("reads the times from the environment", () => {
    process.env.GAME_INACTIVITY_MS = "5000";
    process.env.GAME_EVICTION_INTERVAL_MS = "1000";

    assert.equal(getGameInactivityMs(), 5000);
    assert.equal(getGameEvictionIntervalMs(), 1000);
  });

  for (const value of ["soon", "0", "-5"]) {
    it(`ignores a time of ${value}`, () => {
      process.env.GAME_INACTIVITY_MS = value;

      assert.equal(getGameInactivityMs(), DEFAULT_GAME_INACTIVITY_MS);
    });
  }

  it("evicts after the configured time when none is given", () => {
    process.env.GAME_INACTIVITY_MS = "10";
    const evictInactiveGames = createInactiveGameEvictor();
    const games = new Map([["g1", { handNumber: 1, tickTimer: null }]]);
    /** @param {number} now */
    const sweep = (now) =>
      evictInactiveGames({
        games,
        clientConnections: createClientConnections(),
        ...mockLogFns(),
        now,
      });

    sweep(0);

    assert.equal(sweep(10), 1);
  });
});
