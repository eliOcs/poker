import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { createServerApp } from "../../src/backend/server-app.js";
import { GUEST_CLEANUP_INTERVAL_MS } from "../../src/backend/guest-user-cleanup.js";
import * as Store from "../../src/backend/store.js";
import { loadSavedGame } from "../../src/backend/poker/saved-game.js";
import { WS_CLOSE_GAME_NOT_FOUND } from "../../src/shared/ws-close-codes.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { writeTournamentSummary } from "../../src/backend/poker/hand-history/io.js";
import { writeTournamentTable } from "./write-tournament-table.js";
import { finishedSummary } from "./finished-summary.js";

const ONE_HOUR_MS = 60 * 60 * 1000;

const FAKE_ENGINE = new URL("../fake-bot-engine.js", import.meta.url).pathname;
const emailSinkDir = process.env.EMAIL_SINK_DIR;

describe("server app", () => {
  /** @type {string} */
  let dataDir;
  /** @type {ReturnType<typeof createServerApp> | undefined} */
  let app;
  /** @type {number} */
  let port;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    process.env.EMAIL_SINK_DIR = dataDir;
    Store._reset();
  });

  afterEach(async () => {
    app?.shutdown("test");
    app = undefined;
    await rm(dataDir, { recursive: true, force: true });
    restoreDataDir();
    if (emailSinkDir === undefined) delete process.env.EMAIL_SINK_DIR;
    else process.env.EMAIL_SINK_DIR = emailSinkDir;
  });

  /** @param {Parameters<typeof createServerApp>[0]} [env] */
  async function start(env = {}) {
    app = createServerApp(env);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    port = /** @type {import("node:net").AddressInfo} */ (app.server.address())
      .port;
  }

  /**
   * @param {string} path
   * @param {{ method?: string, cookie?: string, body?: unknown }} [options]
   */
  function request(path, { method = "GET", cookie, body } = {}) {
    return fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: cookie ? { cookie } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  /** @param {string} id */
  function signedUpCookie(id) {
    Store.saveUser({
      id,
      name: id,
      email: `${id}@example.com`,
      settings: { volume: 0.75, vibration: true },
    });
    return `phg=${id}`;
  }

  /** A new guest's session cookie. */
  async function guestCookie() {
    const response = await request("/api/learn/bots", { method: "DELETE" });
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    return cookie;
  }

  /**
   * @param {string} path
   * @param {string} cookie
   */
  function connect(path, cookie) {
    return new WebSocket(`ws://127.0.0.1:${port}${path}`, {
      headers: { cookie },
    });
  }

  it("answers its routes and refuses unknown ones", async () => {
    await start();

    const up = await request("/up");
    const missing = await request("/api/missing");

    assert.equal(await up.text(), "OK");
    assert.equal(missing.status, 404);
  });

  it("gives a signed-in player a request budget of their own", async () => {
    await start();
    const cookie = await guestCookie();

    for (let sent = 1; sent < 1_000; sent += 100) {
      await Promise.all(
        Array.from({ length: 100 }, () => request("/up").then((r) => r.text())),
      );
    }
    const anonymous = await request("/up");
    const player = await request("/up", { cookie });

    assert.equal(anonymous.status, 429);
    assert.equal(anonymous.headers.get("retry-after"), "1800");
    assert.equal(player.status, 200);
  });

  it("refuses bot tables without a bot engine", async () => {
    await start();

    const response = await request("/api/learn/bots", { method: "POST" });

    assert.equal(response.status, 503);
  });

  it("opens a bot table once its bot engine is ready and counts down to its first hand", async () => {
    await start({ BOT_ENGINE_PATH: FAKE_ENGINE, BOT_BLUEPRINT_PATH: "policy" });
    const cookie = await guestCookie();

    let response = await request("/api/learn/bots", { method: "POST", cookie });
    for (let i = 0; i < 100 && response.status === 503; i++) {
      await delay(20);
      response = await request("/api/learn/bots", { method: "POST", cookie });
    }
    assert.equal(response.status, 200);
    const { id } = await response.json();
    const learner = connect(`/learn/bots/${id}`, cookie);
    /** @type {number[]} */
    const countdowns = [];
    learner.on("message", (data) => {
      const message = JSON.parse(String(data));
      if (!("type" in message)) countdowns.push(message.countdown);
    });

    for (let i = 0; i < 150 && new Set(countdowns).size < 2; i++) {
      await delay(20);
    }

    const [first] = countdowns;
    assert.equal(
      countdowns.find((countdown) => countdown !== first),
      (first ?? 0) - 1,
    );
  });

  it("turns away a lobby connection for a tournament it does not hold", async () => {
    await start();
    const cookie = await guestCookie();

    const [code] = await once(connect("/mtt/missing", cookie), "close");

    assert.equal(code, WS_CLOSE_GAME_NOT_FOUND);
  });

  it("deals a tournament's tables once its owner starts it and tells its lobby", async () => {
    await start();
    const owner = signedUpCookie("owner");
    const rival = signedUpCookie("rival");
    const created = await request("/mtt", {
      method: "POST",
      cookie: owner,
      body: {},
    });
    const { id } = await created.json();
    await request(`/api/mtt/${id}/register`, { method: "POST", cookie: rival });
    const rivalLobby = connect(`/mtt/${id}`, rival);
    /** @type {string[]} */
    const lobbyStatuses = [];
    rivalLobby.on("message", (data) => {
      lobbyStatuses.push(JSON.parse(String(data)).tournament?.status);
    });
    await once(rivalLobby, "message");

    const started = await request(`/api/mtt/${id}/start`, {
      method: "POST",
      cookie: owner,
    });
    for (let i = 0; i < 100 && !lobbyStatuses.includes("running"); i++) {
      await delay(10);
    }

    assert.equal(started.status, 200);
    const lobby = await (
      await request(`/api/mtt/${id}`, { cookie: owner })
    ).json();
    assert.equal(lobby.status, "running");
    assert.equal(lobby.tables.length, 1);
    assert.deepEqual(
      [lobbyStatuses[0], lobbyStatuses.at(-1)],
      ["registration", "running"],
    );
  });

  it("fails a lobby connection whose tournament summary is corrupt", async (t) => {
    t.mock.method(console, "error", () => {});
    await start();
    const cookie = await guestCookie();
    await writeFile(join(dataDir, "brokenmtt.ots"), "{");

    const lobby = connect("/mtt/brokenmtt", cookie);
    lobby.on("error", () => {});
    const answer = await Promise.race([
      once(lobby, "unexpected-response").then(([, res]) => res.statusCode),
      once(lobby, "close").then(([code]) => `closed with ${code}`),
    ]);

    assert.equal(answer, 500);
  });

  it("logs a guest cleanup the locked database refuses and keeps serving", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const errors = t.mock.method(console, "error", () => {});
    await start();
    const otherWriter = new DatabaseSync(join(dataDir, "poker.db"));
    otherWriter.exec("BEGIN EXCLUSIVE");

    t.mock.timers.tick(GUEST_CLEANUP_INTERVAL_MS);
    otherWriter.exec("ROLLBACK");
    otherWriter.close();
    const up = await request("/up");

    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /guest cleanup failed/,
    );
    assert.equal(up.status, 200);
  });

  it("drops a finished tournament nobody has watched for an hour at its hourly sweep", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"] });
    const logs = t.mock.method(console, "log", () => {});
    await start();
    writeTournamentTable("done", "doneTable", ["p1", "p2"]);
    await writeTournamentSummary("done", {
      ...finishedSummary("done"),
      type: "MTT",
      flags: [],
    });
    const lobby = connect("/mtt/done", signedUpCookie("p1"));
    await once(lobby, "message");
    lobby.close();
    await once(lobby, "close");

    t.mock.timers.tick(ONE_HOUR_MS);
    t.mock.timers.tick(ONE_HOUR_MS);

    assert.ok(
      logs.mock.calls.some((call) =>
        String(call.arguments[0]).includes("tournament evicted"),
      ),
    );
  });

  it("saves a running tournament with its tables at shutdown and brings it back", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    await start();
    const owner = signedUpCookie("owner");
    const rival = signedUpCookie("rival");
    const created = await request("/mtt", {
      method: "POST",
      cookie: owner,
      body: {},
    });
    const { id } = await created.json();
    await request(`/api/mtt/${id}/register`, { method: "POST", cookie: rival });
    await request(`/api/mtt/${id}/start`, { method: "POST", cookie: owner });
    const before = await (
      await request(`/api/mtt/${id}`, { cookie: owner })
    ).json();

    app?.shutdown("SIGTERM");
    await start();
    const after = await (
      await request(`/api/mtt/${id}`, { cookie: owner })
    ).json();

    assert.equal(
      errors.mock.calls.some((call) =>
        String(call.arguments[0]).includes("tournament save failed"),
      ),
      false,
    );
    assert.equal(after.status, "running");
    assert.deepEqual(after.tables, before.tables);
  });

  it("closes its connections and its server on shutdown", async () => {
    await start();
    const cookie = await guestCookie();
    const table = await request("/cash", { method: "POST", cookie });
    const { id } = await table.json();
    const client = connect(`/cash/${id}`, cookie);
    await once(client, "open");
    const closed = once(client, "close");
    const serverClosed = once(/** @type {typeof app} */ (app).server, "close");

    app?.shutdown("SIGTERM");
    app = undefined;

    const [code] = await closed;
    assert.equal(code, 1001);
    await serverClosed;
    assert.equal(loadSavedGame(id)?.id, id);
  });
});
