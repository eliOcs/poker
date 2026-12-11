import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createTournamentPageRoutes } from "../../src/backend/tournament-page-routes.js";
import { createMttContext, createUser } from "./mtt-test-context.js";
import { serveRoutes } from "./serve-routes.js";

describe("tournament page routes", () => {
  const ctx = createMttContext();
  /** @type {Awaited<ReturnType<typeof serveRoutes>>} */
  let server;

  beforeEach(async () => {
    ctx.setup();
    server = await serveRoutes(
      createTournamentPageRoutes({ mttManager: ctx.manager }),
    );
  });

  afterEach(async () => {
    await server.close();
    ctx.teardown();
  });

  /** @param {string} path */
  async function readPage(path) {
    return (await server.request(path)).text();
  }

  it("titles a tournament's lobby and tables after it", async () => {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("alice", "Alice"),
      buyIn: 500,
      tableSize: 6,
      maxRebuys: 0,
      entryPeriodLevels: 0,
    });
    ctx.manager.registerPlayer(tournamentId, createUser("bob", "Bob"));
    const lobby = await readPage(`/mtt/${tournamentId}`);
    ctx.manager.startTournament(tournamentId, "alice");
    const [table] = ctx.manager.getTournamentView(tournamentId, "alice").tables;
    const tablePage = await readPage(
      `/mtt/${tournamentId}/tables/${table?.tableId}`,
    );

    assert.match(
      lobby,
      /<title>Multi-Table Tournament \| Pluton Poker<\/title>/,
    );
    assert.match(
      lobby,
      /content="Alice&#39;s Texas Hold&#39;em tournament: \$5 buy-in, 6-max, .* 2 players registered so far\./,
    );
    assert.match(
      tablePage,
      /<title>Final Table, Multi-Table Tournament \| Pluton Poker<\/title>/,
    );
  });

  it("titles a tournament it does not have generically", async () => {
    assert.match(
      await readPage("/mtt/nothing"),
      /<title>Poker tournament \| Pluton Poker<\/title>/,
    );
  });
});
