import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { loadSavedGame, saveGame } from "../../src/backend/poker/saved-game.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import {
  createInactiveGameEvictor,
  getGameEvictionIntervalMs,
  getGameInactivityMs,
} from "../../src/backend/game-eviction.js";

const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * @param {number} handNumber
 * @param {NodeJS.Timeout | null} tickTimer
 * @param {"cash" | "mtt"} [kind]
 */
function idleGame(handNumber, tickTimer, kind = "cash") {
  const game =
    kind === "mtt"
      ? PokerGame.createMttTable({
          tournamentId: "mtt1",
          tableName: "Table 1",
          startTime: "2026-01-01T00:00:00.000Z",
        })
      : PokerGame.create();
  return Object.assign(game, { handNumber, tickTimer });
}

/** @type {string} */
let dataDir;

beforeEach(async () => {
  dataDir = await createTempDataDir();
  process.env.DATA_DIR = dataDir;
});

afterEach(async () => {
  restoreDataDir();
  await rm(dataDir, { recursive: true, force: true });
});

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
    const game = idleGame(3, null);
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
    const game = idleGame(10, null);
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
    const game = idleGame(1, null);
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
    const game = idleGame(
      2,
      setInterval(() => {}, 1000),
    );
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
    const game = idleGame(2, null, "mtt");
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
    const game = idleGame(3, null);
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

describe("saving evicted games", () => {
  /** @param {Map<string, import('../../src/backend/poker/game.js').Game>} games */
  function evictAll(games) {
    const evictInactiveGames = createInactiveGameEvictor(1);
    for (const now of [0, 2]) {
      evictInactiveGames({
        games,
        clientConnections: createClientConnections(),
        ...mockLogFns(),
        now,
      });
    }
  }

  it("saves an idle game it evicts, to come back as it was", () => {
    const game = idleGame(4, null);
    game.seats[0] = Seat.occupied({ id: "alice", name: "Alice" }, 1500);
    evictAll(new Map([[game.id, game]]));

    const restored = loadSavedGame(game.id);
    assert.equal(restored?.handNumber, 4);
    assert.deepEqual(restored?.seats[0], {
      ...game.seats[0],
      disconnected: true,
    });
  });

  it("keeps the last save of a game evicted in the middle of a hand", (t) => {
    t.mock.method(console, "warn", () => {});
    const game = idleGame(4, null);
    saveGame(game);
    game.handNumber = 5;
    game.hand.phase = "flop";
    const games = new Map([[game.id, game]]);

    evictAll(games);

    assert.equal(games.size, 0);
    assert.equal(loadSavedGame(game.id)?.handNumber, 4);
  });

  it("opens no turn at a game it evicted while that turn waited to open", (t) => {
    t.mock.method(console, "warn", () => {});
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let opened = false;
    const game = idleGame(4, null);
    game.hand.phase = "flop";
    game.turnTimer = setTimeout(() => {
      opened = true;
    }, 500);

    evictAll(new Map([[game.id, game]]));
    t.mock.timers.tick(1000);

    assert.equal(opened, false);
  });

  it("evicts a game it cannot save, and logs it", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const game = idleGame(4, null);
    await mkdir(
      join(String(process.env.DATA_DIR), `${game.id}.game.json.tmp`),
      {
        recursive: true,
      },
    );
    const games = new Map([[game.id, game]]);

    evictAll(games);

    assert.equal(games.size, 0);
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /game save failed/,
    );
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

    assert.equal(getGameInactivityMs(), ONE_HOUR_MS);
    assert.equal(getGameEvictionIntervalMs(), ONE_HOUR_MS);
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

      assert.equal(getGameInactivityMs(), ONE_HOUR_MS);
    });
  }

  it("evicts after the configured time when none is given", () => {
    process.env.GAME_INACTIVITY_MS = "10";
    const evictInactiveGames = createInactiveGameEvictor();
    const games = new Map([["g1", idleGame(1, null)]]);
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

describe("deleting abandoned saves", () => {
  const THIRTY_DAYS_MS = 30 * 24 * ONE_HOUR_MS;
  const savedAt = Date.parse("2026-01-01T00:00:00.000Z");

  /**
   * @param {Map<string, import('../../src/backend/poker/game.js').Game>} games
   * @param {number} now
   */
  function sweep(games, now) {
    createInactiveGameEvictor(ONE_HOUR_MS)({
      games,
      clientConnections: createClientConnections(),
      ...mockLogFns(),
      now,
    });
  }

  /** A save outside memory dates from when its table was last open. */
  function abandonedGame() {
    const game = idleGame(4, null);
    saveGame(game);
    const at = new Date(savedAt);
    utimesSync(join(dataDir, `${game.id}.game.json`), at, at);
    return game;
  }

  it("deletes the save of a table nobody played at or opened for 30 days", () => {
    const game = abandonedGame();

    sweep(new Map(), savedAt + THIRTY_DAYS_MS - 1);
    assert.ok(loadSavedGame(game.id));

    sweep(new Map(), savedAt + THIRTY_DAYS_MS);
    assert.equal(loadSavedGame(game.id), undefined);
  });

  it("keeps the other files of the data directory however old they are", () => {
    const at = new Date(savedAt);
    const others = ["table.ohh", "mtt.ots", "mtt.mtt.json"].map((name) => {
      const filePath = join(dataDir, name);
      writeFileSync(filePath, "{}");
      utimesSync(filePath, at, at);
      return filePath;
    });

    sweep(new Map(), savedAt + 2 * THIRTY_DAYS_MS);

    assert.deepEqual(others.filter(existsSync), others);
  });

  it("keeps the save of a table in memory however old it is", () => {
    const game = abandonedGame();

    sweep(new Map([[game.id, game]]), savedAt + 2 * THIRTY_DAYS_MS);

    assert.ok(loadSavedGame(game.id));
  });

  it("logs a sweep that cannot read the data directory", (t) => {
    const errors = t.mock.method(console, "error", () => {});
    process.env.DATA_DIR = join(dataDir, "missing");

    sweep(new Map(), savedAt);

    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /abandoned saves not deleted/,
    );
  });
});
