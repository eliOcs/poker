import { describe, it } from "node:test";
import assert from "node:assert";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Player from "../../src/backend/poker/player.js";
import * as Seat from "../../src/backend/poker/seat.js";
import {
  createGameRoutes,
  findActiveGamePath,
} from "../../src/backend/game-routes.js";
import { DEFAULT_ENTRY_PERIOD_LEVELS } from "../../src/backend/mtt-entry-policy.js";
import { spectatorView } from "./poker/test-helpers.js";
import { serveRoutes } from "./route-server.js";
import {
  createMttContext,
  createUser,
  tournamentView,
  entrantView,
} from "./mtt-test-context.js";

describe("game-routes", () => {
  it("returns the live cash path for a seated player", () => {
    const user = { id: "u1", name: "Alice", settings: {} };
    const game = PokerGame.create({ kind: "cash" });
    game.seats[2] = Seat.occupied(Player.fromUser(user), 5000);

    const path = findActiveGamePath(new Map([[game.id, game]]), user.id);

    assert.strictEqual(path, `/cash/${game.id}`);
  });

  it("returns a path for a sitting out player while the game is running", () => {
    const user = { id: "u1", name: "Alice", settings: {} };
    const game = PokerGame.create({ kind: "cash" });
    game.seats[2] = Seat.occupied(Player.fromUser(user), 5000, true);

    const path = findActiveGamePath(new Map([[game.id, game]]), user.id);

    assert.strictEqual(path, `/cash/${game.id}`);
  });

  it("does not return a path for a finished sitngo", () => {
    const user = { id: "u1", name: "Alice", settings: {} };
    const game = PokerGame.createTournament();
    game.seats[2] = Seat.occupied(Player.fromUser(user), 5000);
    game.tournament.winner = 2;
    game.running = false;

    const path = findActiveGamePath(new Map([[game.id, game]]), user.id);

    assert.strictEqual(path, undefined);
  });

  it("returns the MTT table path for a seated player", () => {
    const user = { id: "u1", name: "Alice", settings: {} };
    const table = PokerGame.createMttTable({
      tournamentId: "mtt123",
      tableName: "Table 1",
      startTime: null,
    });
    table.seats[1] = Seat.occupied(Player.fromUser(user), 5000);

    const path = findActiveGamePath(new Map([[table.id, table]]), user.id);

    assert.strictEqual(path, `/mtt/mtt123/tables/${table.id}`);
  });

  it("ignores games where the player is not seated", () => {
    const user = { id: "u1", name: "Alice", settings: {} };
    const game = PokerGame.create({ kind: "cash" });

    const path = findActiveGamePath(new Map([[game.id, game]]), user.id);

    assert.strictEqual(path, undefined);
  });

  it("validates speed when creating Sit & Go and MTT tournaments", async (t) => {
    const ctx = createMttContext();
    ctx.setup();
    t.after(() => ctx.teardown());
    const owner = createUser("owner");
    const server = await serveRoutes(
      createGameRoutes({ [owner.id]: owner }, ctx.games, () => {}, {
        mttManager: ctx.manager,
      }),
    );
    t.after(() => server.close());

    const response = await server.request("/mtt", {
      method: "POST",
      userId: owner.id,
      body: { seats: 9, buyIn: 1_000, entryPeriodLevels: 7 },
    });

    assert.equal(response.status, 200);
    const { id } = await response.json();
    const lobby = tournamentView(ctx.manager, id);
    assert.equal(lobby.entryPeriodLevels, DEFAULT_ENTRY_PERIOD_LEVELS);
    assert.equal(lobby.speed, "normal");

    const invalidResponse = await server.request("/mtt", {
      method: "POST",
      userId: owner.id,
      body: { speed: "hyper" },
    });
    assert.equal(invalidResponse.status, 400);
    assert.deepEqual(await invalidResponse.json(), {
      error: "invalid tournament speed",
      status: 400,
    });

    const sitAndGoResponse = await server.request("/sitngo", {
      method: "POST",
      userId: owner.id,
      body: { seats: 2, speed: "turbo" },
    });
    assert.equal(sitAndGoResponse.status, 200);
    const { id: sitAndGoId } = await sitAndGoResponse.json();
    const sitAndGo = ctx.games.get(sitAndGoId);
    assert.ok(sitAndGo);
    assert.equal(spectatorView(sitAndGo).tournament.speed, "turbo");
    assert.equal(spectatorView(sitAndGo).tournament.durationMinutes, 80);
  });

  it("accepts open and rejects closed late registration over HTTP", async (t) => {
    const ctx = createMttContext();
    ctx.setup();
    t.after(() => ctx.teardown());
    const owner = createUser("owner");
    const latePlayer = createUser("late");
    const closedPlayer = createUser("closed");
    const users = {
      [owner.id]: owner,
      [latePlayer.id]: latePlayer,
      [closedPlayer.id]: closedPlayer,
    };
    const tournamentId = ctx.manager.createTournament({
      owner,
      buyIn: 500,
      tableSize: 6,
      maxRebuys: 0,
    });
    ctx.manager.registerPlayer(tournamentId, createUser("p2"));
    ctx.manager.startTournament(tournamentId, owner.id);
    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const table = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(table);
    table.hand.phase = "flop";
    const server = await serveRoutes(
      createGameRoutes(users, ctx.games, () => {}, {
        mttManager: ctx.manager,
      }),
    );
    t.after(() => server.close());
    const path = `/api/mtt/${tournamentId}/register`;

    const acceptedResponse = await server.request(path, {
      method: "POST",
      userId: latePlayer.id,
    });
    assert.equal(acceptedResponse.status, 200);
    await acceptedResponse.json();
    assert.equal(
      entrantView(ctx.manager, tournamentId, latePlayer.id).status,
      "registered",
    );

    tournament.entryPeriodOpen = false;
    const rejectedResponse = await server.request(path, {
      method: "POST",
      userId: closedPlayer.id,
    });
    assert.equal(rejectedResponse.status, 400);
    assert.deepEqual(await rejectedResponse.json(), {
      error: "registration is closed",
      status: 400,
    });
    assert.equal(
      tournamentView(ctx.manager, tournamentId).entrants.some(
        (entrant) => entrant.playerId === closedPlayer.id,
      ),
      false,
    );
  });
});
