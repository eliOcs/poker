import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { once } from "node:events";
import { Writable } from "node:stream";
import {
  createRoutes,
  getOrCreateUser,
  handleRequest,
  logFrontendErrorReport,
} from "../../src/backend/http-routes.js";
import * as Store from "../../src/backend/store.js";
import { createLog } from "../../src/backend/logger.js";

describe("http-routes", () => {
  let originalConsoleError;

  beforeEach(() => {
    Store._reset();
    Store.initialize(":memory:");
    originalConsoleError = console.error;
  });

  afterEach(() => {
    console.error = originalConsoleError;
    Store.close();
  });

  it("adds session player context to the request log for an existing session user", () => {
    const user = {
      id: "user-1",
      name: "Alice",
      settings: { volume: 0.75, vibration: true },
    };
    const users = { [user.id]: user };
    const req = { headers: { cookie: "phg=user-1" } };
    /** @type {Array<[string, string]>} */
    const headers = [];
    const res = {
      setHeader(name, value) {
        headers.push([name, value]);
      },
    };
    const log = { context: {} };

    const resolvedUser = getOrCreateUser(req, res, users, log);

    assert.strictEqual(resolvedUser, user);
    assert.deepStrictEqual(log.context, {
      session: {
        playerId: "user-1",
        playerName: "Alice",
        signedIn: false,
      },
    });
    assert.deepStrictEqual(headers, [
      [
        "Set-Cookie",
        "phg=user-1; Max-Age=2592000; HttpOnly; SameSite=Strict; Path=/",
      ],
    ]);
  });

  it("adds session player context to the request log when creating a new session user", () => {
    const users = {};
    /** @type {Array<[string, string]>} */
    const headers = [];
    const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const res = {
      setHeader(name, value) {
        headers.push([name, value]);
      },
    };
    const log = { context: {} };

    const resolvedUser = getOrCreateUser(req, res, users, log);

    assert.ok(resolvedUser.id);
    assert.strictEqual(users[resolvedUser.id], resolvedUser);
    assert.strictEqual(log.context.session.playerId, resolvedUser.id);
    assert.strictEqual(log.context.session.playerName, undefined);
    assert.strictEqual(log.context.session.signedIn, false);
    assert.ok(log.context.userCreateRateLimit);
    assert.strictEqual(headers[0][0], "Set-Cookie");
    assert.match(headers[0][1], /Max-Age=2592000/);
  });

  it("does not create a guest for an SPA page request", async () => {
    const users = {};
    const routes = createRoutes(users, new Map(), () => {});
    const response = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    const headers = {};
    response.writeHead = (_status, values = {}) =>
      Object.assign(headers, values);

    const finished = once(response, "finish");
    await handleRequest(
      { method: "GET", url: "/", headers: {} },
      response,
      routes,
      { users, games: new Map(), broadcast: () => {}, log: createLog("test") },
    );
    await finished;

    assert.equal(headers["set-cookie"], undefined);
    assert.equal(Store.count(), 0);
    assert.deepStrictEqual(users, {});
  });

  for (const path of [
    "/about",
    "/avatar",
    "/?modal=settings",
    "/?modal=sign-in",
    "/?modal=sign-up",
    "/players/mtx1ernzca42?modal=settings",
    "/cash/abc123?modal=settings",
    "/sitngo/abc123?modal=settings",
    "/mtt/abc123?modal=settings",
    "/mtt/abc123/tables/def456?modal=settings",
    "/history/abc123?modal=settings",
    "/history/abc123/1?modal=settings",
    "/mtt?modal=settings",
    "/about?modal=settings",
    "/avatar?modal=settings",
    "/release-notes?modal=settings",
    "/learn",
    "/learn/preflop?source=practice&modal=learn-details",
    "/learn/bots",
    "/auth/email-sign-in/callback?token=abc123",
  ]) {
    it(`serves ${path} through the SPA`, async () => {
      const routes = createRoutes({}, new Map(), () => {});
      const response = new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      });
      const headers = {};
      response.writeHead = (status, values = {}) => {
        headers.status = status;
        Object.assign(headers, values);
      };

      const finished = once(response, "finish");
      await handleRequest(
        { method: "GET", url: path, headers: {} },
        response,
        routes,
        {
          users: {},
          games: new Map(),
          broadcast: () => {},
          log: createLog("test"),
        },
      );
      await finished;

      assert.equal(headers.status, 200);
      assert.match(headers["content-type"], /text\/html/);
    });
  }

  it("logs frontend errors with session and client context", () => {
    /** @type {string[]} */
    const lines = [];
    console.error = (line) => lines.push(String(line));

    logFrontendErrorReport(
      {
        url: "/api/client-errors",
        method: "POST",
      },
      {
        id: "user-1",
        name: "Alice",
        settings: { volume: 0.75, vibration: true },
      },
      {
        type: "unhandledrejection",
        message: "Cannot read properties of undefined",
        stack: "TypeError: Cannot read properties of undefined",
        route: "/cash/abc123",
        gameId: "abc123",
        line: 12,
        column: 9,
        source: "window.unhandledrejection",
      },
    );

    assert.equal(lines.length, 1);
    assert.match(lines[0], /frontend_error/);
    assert.match(lines[0], /playerId":"user-1"/);
    assert.match(lines[0], /"gameId":"abc123"/);
    assert.match(lines[0], /"route":"\/cash\/abc123"/);
  });

  it("rejects frontend error reports without a message", () => {
    assert.throws(
      () =>
        logFrontendErrorReport(
          {
            url: "/api/client-errors",
            method: "POST",
          },
          {
            id: "user-1",
            name: "Alice",
            settings: { volume: 0.75, vibration: true },
          },
          { type: "error" },
        ),
      /Frontend error message is required/,
    );
  });

  it("rejects a frontend error report that is not an object", () => {
    assert.throws(
      () =>
        logFrontendErrorReport(
          { url: "/api/client-errors", method: "POST" },
          { id: "user-1", settings: { volume: 0.75, vibration: true } },
          "boom",
        ),
      /Invalid frontend error payload/,
    );
  });

  it("logs a frontend warning, keeping only text and numbers where expected", () => {
    /** @type {string[]} */
    const lines = [];
    const originalWarn = console.warn;
    console.warn = (line) => lines.push(String(line));
    try {
      logFrontendErrorReport(
        { url: "/api/client-errors", method: "POST" },
        { id: "user-1", settings: { volume: 0.75, vibration: true } },
        { level: "warn", message: " slow ", type: "  ", line: "12", stack: 5 },
      );
    } finally {
      console.warn = originalWarn;
    }

    assert.equal(lines.length, 1);
    assert.match(
      String(lines[0]),
      /frontend\S*=\{"type":"error","message":"slow"\}/,
    );
  });
});
