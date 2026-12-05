import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRoutes } from "../../src/backend/http-routes.js";
import { clearEmailSignInTokens } from "../../src/backend/sign-in.js";
import * as Store from "../../src/backend/store.js";
import { serveRoutes } from "./serve-routes.js";

const originalAppOrigin = process.env.APP_ORIGIN;

describe("email sign-in routes", () => {
  /** @type {Record<string, import("../../src/backend/user.js").User>} */
  let users;
  /** @type {string[]} */
  let sentLinks;
  /** @type {Awaited<ReturnType<typeof serveRoutes>>} */
  let server;

  beforeEach(async () => {
    process.env.APP_ORIGIN = "https://plutonpoker.com";
    Store._reset();
    Store.initialize(":memory:");
    clearEmailSignInTokens();
    users = {};
    sentLinks = [];
    const games = new Map();
    const routes = createRoutes(users, games, () => {}, {
      sendSignInEmail: async ({ toEmail, signInUrl }) => {
        sentLinks.push(signInUrl);
        return { kind: "sign_in", toEmail };
      },
    });
    server = await serveRoutes(routes, { users, games });
  });

  afterEach(async () => {
    await server.close();
    Store.close();
    if (originalAppOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = originalAppOrigin;
  });

  /**
   * @param {import("../../src/backend/user.js").User} guest
   * @param {unknown} body
   */
  function requestLink(guest, body) {
    users[guest.id] = guest;
    Store.saveUser(guest);
    return server.request("/api/sign-in-links", {
      method: "POST",
      userId: guest.id,
      body,
    });
  }

  function followLatestLink() {
    const token = new URL(
      /** @type {string} */ (sentLinks.at(-1)),
    ).searchParams.get("token");
    return server.request("/api/sign-in-links/verify", {
      method: "POST",
      body: { token },
    });
  }

  /** @param {string} id @param {string} [name] */
  function guest(id, name) {
    return { id, name, settings: { volume: 0.75, vibration: true } };
  }

  it("asks for a valid email", async () => {
    for (const body of [{}, { email: "not-an-email" }]) {
      const response = await requestLink(guest("guest1"), body);
      assert.equal(response.status, 400);
    }
  });

  it("refuses to verify without a token", async () => {
    const response = await server.request("/api/sign-in-links/verify", {
      method: "POST",
      body: {},
    });

    assert.equal(response.status, 400);
  });

  it("returns home after signing in when no return path was asked for", async () => {
    await requestLink(guest("guest1", "Alice"), { email: "alice@example.com" });

    const response = await followLatestLink();

    assert.deepEqual(await response.json(), { returnPath: "/" });
    assert.equal(Store.loadUser("guest1")?.email, "alice@example.com");
  });

  it("creates the account when the guest who asked is gone", async () => {
    await requestLink(guest("guest1", "Alice"), { email: "alice@example.com" });
    delete users.guest1;
    Store.deleteUser("guest1");

    await followLatestLink();

    const account = Store.loadUser("guest1");
    assert.equal(account?.email, "alice@example.com");
    assert.equal(account?.name, undefined);
  });

  it("gives an account without a name the name its guest chose", async () => {
    Store.saveUser({ ...guest("account"), email: "alice@example.com" });
    await requestLink(guest("guest1", "Alice"), { email: "alice@example.com" });

    await followLatestLink();

    assert.equal(Store.loadUser("account")?.name, "Alice");
  });
});
