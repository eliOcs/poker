import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as Store from "../../src/backend/store.js";
import { createPlayerRoutes } from "../../src/backend/player-routes.js";
import { createMttContext, createUser } from "./mtt-test-context.js";
import { serveRoutes } from "./serve-routes.js";

describe("player routes", () => {
  const ctx = createMttContext();
  /** @type {Awaited<ReturnType<typeof serveRoutes>>} */
  let server;

  beforeEach(async () => {
    ctx.setup();
    Store.saveUser(createUser("alice", "Alice"));
    server = await serveRoutes(
      createPlayerRoutes(ctx.games, { mttManager: ctx.manager }),
    );
  });

  afterEach(async () => {
    await server.close();
    ctx.teardown();
  });

  it("titles a profile page after its player", async () => {
    const known = await (await server.request("/players/alice")).text();
    const unknown = await (await server.request("/players/nobody")).text();

    assert.match(
      known,
      /<title>Alice&#39;s poker profile \| Pluton Poker<\/title>/,
    );
    assert.match(
      known,
      /<meta property="og:description" content="Alice plays Texas Hold&#39;em/,
    );
    assert.match(unknown, /<title>Player profile \| Pluton Poker<\/title>/);
  });
});
