import assert from "node:assert";
import { Readable } from "node:stream";
import { createRoutes } from "../../src/backend/http-routes.js";
import * as Store from "../../src/backend/store.js";

export function createLog() {
  return { context: {} };
}

export function createRequest(url, method, body = null) {
  const req = Readable.from(body ? [JSON.stringify(body)] : []);
  req.url = url;
  req.method = method;
  req.headers = {
    host: "plutonpoker.com",
    "x-forwarded-proto": "https",
  };
  req.socket = { remoteAddress: "127.0.0.1" };
  return req;
}

export function createResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(name, value) {
      this.headers[name] = value;
    },
    writeHead(statusCode, headers = {}) {
      this.statusCode = statusCode;
      Object.assign(this.headers, headers);
    },
    end(chunk = "") {
      this.body += String(chunk);
    },
  };
}

export function findRoute(routes, method, path) {
  return routes.find(
    (route) => route.method === method && String(route.path) === String(path),
  );
}

/**
 * Sends a fresh guest a link to sign in to the account "registered-user",
 * running `prepare` with the guest's id once the link is sent. `verify`
 * opens the link.
 * @param {{ users: Record<string, import('../../src/backend/user.js').User>, games: Map<string, import('../../src/backend/poker/game.js').Game>, clientConnections: Map<object, { user: import('../../src/backend/user.js').User, gameId?: string }>, broadcast: (gameId: string) => void, prepare: (guestUserId: string) => void | Promise<void> }} options
 */
export async function signGuestIntoRegisteredAccount({
  users,
  games,
  clientConnections,
  broadcast,
  prepare,
}) {
  let signInUrl = "";
  Store.saveUser({
    id: "registered-user",
    name: "Registered",
    email: "player@example.com",
    settings: { volume: 0.25, vibration: true },
  });
  const routes = createRoutes(users, games, broadcast, {
    sendSignInEmail: async (payload) => {
      signInUrl = payload.signInUrl;
    },
    clientConnections,
  });
  const requestRes = createResponse();
  await findRoute(routes, "POST", "/api/sign-in-links").handler({
    req: createRequest("/api/sign-in-links", "POST", {
      email: "player@example.com",
      returnPath: "/cash/test-game",
    }),
    res: requestRes,
    match: null,
    users,
    games,
    broadcast: () => {},
    log: { context: {} },
  });
  const guestUserId = String(requestRes.headers["Set-Cookie"]).match(
    /phg=([^;]+)/,
  )?.[1];
  assert.ok(guestUserId);
  await prepare(guestUserId);

  const token = new URL(signInUrl).searchParams.get("token");
  const verify = async () => {
    const verifyRes = createResponse();
    await findRoute(routes, "POST", "/api/sign-in-links/verify").handler({
      req: createRequest("/api/sign-in-links/verify", "POST", { token }),
      res: verifyRes,
      match: null,
      users,
      games,
      broadcast,
      log: createLog(),
    });
    return verifyRes;
  };
  return { guestUserId, verify };
}
