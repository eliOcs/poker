import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as Seat from "../../src/backend/poker/seat.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Store from "../../src/backend/store.js";
import { createGameRoutes } from "../../src/backend/game-routes.js";
import { createMttContext, createUser } from "./mtt-test-context.js";
import { serveRoutes } from "./serve-routes.js";
import { spectatorView } from "./poker/test-helpers.js";

describe("game routes over HTTP", () => {
  const ctx = createMttContext();
  const owner = createUser("owner", "Owner");
  const player = createUser("player", "Player");
  /** @type {Awaited<ReturnType<typeof serveRoutes>>} */
  let server;

  beforeEach(async () => {
    ctx.setup();
    owner.name = "Owner";
    owner.settings = { volume: 0.75, vibration: true };
    server = await serveRoutes(
      createGameRoutes(
        { [owner.id]: owner, [player.id]: player, late: createUser("late") },
        ctx.games,
        () => {},
        { mttManager: ctx.manager, sendTournamentStartEmail: async () => {} },
      ),
    );
  });

  afterEach(async () => {
    await server.close();
    ctx.teardown();
  });

  function createTournament() {
    return ctx.manager.createTournament({ owner, buyIn: 500, tableSize: 6 });
  }

  it("returns the signed-in user and the table they sit at", async () => {
    const game = PokerGame.create({ kind: "cash" });
    game.seats[0] = Seat.occupied({ id: owner.id, name: owner.name }, 1000);
    ctx.games.set(game.id, game);

    const response = await server.request("/api/users/me", {
      userId: owner.id,
    });

    assert.deepEqual(await response.json(), {
      id: owner.id,
      name: "Owner",
      email: owner.email,
      settings: owner.settings,
      activeGamePath: `/cash/${game.id}`,
    });
  });

  it("trims a new name to twenty characters and clears a blank one", async () => {
    const rename = async (/** @type {string} */ name) =>
      (
        await server.request("/api/users/me", {
          method: "PUT",
          userId: owner.id,
          body: { name },
        })
      ).json();

    assert.equal(
      (await rename("  A name far longer than twenty  ")).name,
      "A name far longer th",
    );
    assert.equal((await rename("   ")).name, undefined);
  });

  it("refuses a name that is not text", async () => {
    const response = await server.request("/api/users/me", {
      method: "PUT",
      userId: owner.id,
      body: { name: 5 },
    });

    const me = await server.request("/api/users/me", { userId: owner.id });
    assert.equal(response.status, 400);
    assert.equal((await me.json()).name, "Owner");
  });

  it("refuses a body that is not JSON", async () => {
    const response = await server.request("/api/users/me", {
      method: "PUT",
      userId: owner.id,
      text: "{",
    });

    assert.deepEqual(await response.json(), {
      error: "Invalid JSON payload",
      status: 400,
    });
  });

  it("refuses an amount display the settings do not offer", async () => {
    const response = await server.request("/api/users/me", {
      method: "PUT",
      userId: owner.id,
      body: { settings: { amountDisplay: "cents" } },
    });

    const me = await server.request("/api/users/me", { userId: owner.id });
    assert.equal(response.status, 400);
    assert.deepEqual((await me.json()).settings, {
      volume: 0.75,
      vibration: true,
    });
  });

  it("accepts a frontend error report", async (t) => {
    t.mock.method(console, "error", () => {});

    const response = await server.request("/api/client-errors", {
      method: "POST",
      userId: owner.id,
      body: { message: "Cannot read properties of undefined" },
    });

    assert.equal(response.status, 204);
  });

  it("opens a cash table at the stakes and size asked for", async () => {
    const response = await server.request("/cash", {
      method: "POST",
      userId: owner.id,
      body: { seats: 6, small: 25, big: 50 },
    });

    const { id, type } = await response.json();
    const view = spectatorView(
      /** @type {import("../../src/backend/poker/game.js").Game} */ (
        ctx.games.get(id)
      ),
    );
    assert.equal(type, "cash");
    assert.deepEqual(
      { seats: view.seats.length, blinds: view.blinds },
      { seats: 6, blinds: { ante: 0, small: 25, big: 50 } },
    );
  });

  it("refuses a table size or buy-in it does not offer", async () => {
    for (const [path, body] of [
      ["/cash", { seats: 4 }],
      ["/sitngo", { seats: 3 }],
      ["/sitngo", { buyIn: 123 }],
      ["/mtt", { buyIn: 123 }],
    ]) {
      const response = await server.request(path, {
        method: "POST",
        userId: owner.id,
        body,
      });
      assert.equal(response.status, 400, `${path} ${JSON.stringify(body)}`);
    }
  });

  it("refuses a volume out of range or a vibration that is not on or off", async () => {
    for (const settings of [{ volume: 1.5 }, { vibration: "yes" }]) {
      const response = await server.request("/api/users/me", {
        method: "PUT",
        userId: owner.id,
        body: { settings },
      });
      assert.equal(response.status, 400);
    }
    const me = await server.request("/api/users/me", { userId: owner.id });
    assert.deepEqual((await me.json()).settings, {
      volume: 0.75,
      vibration: true,
    });
  });

  it("renames a tournament, falling back to the default without a name", async () => {
    const tournamentId = createTournament();
    const rename = async (/** @type {unknown} */ body) =>
      (
        await server.request(`/api/mtt/${tournamentId}`, {
          method: "PUT",
          userId: owner.id,
          body,
        })
      ).json();

    assert.equal((await rename({ name: "Friday Night" })).name, "Friday Night");
    assert.equal((await rename({})).name, "Multi-Table Tournament");
    assert.equal((await rename(undefined)).name, "Multi-Table Tournament");
  });

  it("refuses a tournament name that is not text", async () => {
    const tournamentId = createTournament();
    const response = await server.request(`/api/mtt/${tournamentId}`, {
      method: "PUT",
      userId: owner.id,
      body: { name: 7 },
    });

    assert.equal(response.status, 400);
  });

  it("shows a tournament lobby", async () => {
    const tournamentId = createTournament();

    const response = await server.request(`/api/mtt/${tournamentId}`, {
      userId: player.id,
    });

    assert.equal((await response.json()).id, tournamentId);
  });

  it("logs how a registration was seated or why it was refused", async () => {
    const tournamentId = createTournament();
    const register = (/** @type {string} */ id) =>
      server.request(`/api/mtt/${id}/register`, {
        method: "POST",
        userId: player.id,
      });

    await register(tournamentId);
    await register("missing");

    assert.deepEqual(
      server.logs.map(({ context }) =>
        JSON.parse(JSON.stringify(context.mttRegistration)),
      ),
      [
        {
          tournamentId,
          playerId: player.id,
          mode: "pre-start",
          level: 1,
          entryPeriodLevels: 4,
          result: "accepted",
          seating: "pre-start",
        },
        {
          tournamentId: "missing",
          playerId: player.id,
          mode: "pre-start",
          result: "rejected",
          error: "tournament not found",
        },
      ],
    );
  });

  it("seats a late entrant at once between hands and queues one mid-hand", async () => {
    const tournamentId = createTournament();
    ctx.manager.registerPlayer(tournamentId, createUser("p2"));
    ctx.manager.startTournament(tournamentId, owner.id);
    const table = ctx.games.get(
      /** @type {string} */ (
        ctx.manager.getTournament(tournamentId)?.tables[0]?.tableId
      ),
    );
    assert.ok(table);
    const register = (/** @type {string} */ userId) =>
      server.request(`/api/mtt/${tournamentId}/register`, {
        method: "POST",
        userId,
      });

    const seated = await (await register(player.id)).json();
    table.hand.phase = "flop";
    const queued = await (await register("late")).json();

    assert.deepEqual(
      [seated.currentPlayer, queued.currentPlayer],
      [
        { isOwner: false, status: "seated", tableId: table.id, seatIndex: 2 },
        { isOwner: false, status: "registered" },
      ],
    );
  });

  it("unregisters a player before the start", async () => {
    const tournamentId = createTournament();
    ctx.manager.registerPlayer(tournamentId, player);

    const response = await server.request(
      `/api/mtt/${tournamentId}/unregister`,
      { method: "POST", userId: player.id },
    );

    const { entrants } = await response.json();
    assert.deepEqual(
      entrants.map(
        (/** @type {{ playerId: string }} */ entrant) => entrant.playerId,
      ),
      [owner.id],
    );
  });

  it("shows a player's profile and answers 404 for nobody", async () => {
    Store.saveUser(owner);

    const found = await server.request(`/api/players/${owner.id}`);
    const missing = await server.request("/api/players/nobody");

    assert.equal((await found.json()).name, "Owner");
    assert.equal(missing.status, 404);
  });

  it("changes the amount display", async () => {
    const response = await server.request("/api/users/me", {
      method: "PUT",
      userId: owner.id,
      body: { settings: { amountDisplay: "bb" } },
    });

    assert.equal((await response.json()).settings.amountDisplay, "bb");
  });
});
