import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { clearEmailSignInTokens } from "../../src/backend/sign-in.js";
import * as Store from "../../src/backend/store.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { loadSavedGame, saveGame } from "../../src/backend/poker/saved-game.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { seatView } from "./poker/test-helpers.js";
import { signGuestIntoRegisteredAccount } from "./sign-in-test-helpers.js";

/** @type {string} */
let testDataDir;

/**
 * Records a hand two players played at a table that has since left memory,
 * saved as it was after that hand.
 * @param {string} tableId
 * @param {[string, string]} playerIds
 * @param {import('../../src/backend/poker/game.js').Game} [game]
 */
async function evictedTable(
  tableId,
  [first, second],
  game = PokerGame.create({ seats: 2 }),
) {
  game.id = tableId;
  game.seats[0] = Seat.occupied({ id: first }, 1000);
  game.seats[1] = Seat.occupied({ id: second }, 1000);
  game.handNumber = 1;
  HandHistory.startHand(game);
  HandHistory.recordBlind(game.id, first, "sb", 25);
  HandHistory.recordBlind(game.id, second, "bb", 50);
  await HandHistory.finalizeHand(game, [
    { potAmount: 75, winners: [1], awards: [{ seat: 1, amount: 75 }] },
  ]);
  HandHistory.clearRecorder(game.id);
  Store.recordHandActivity(
    [first, second].map((playerId) => ({
      playerId,
      tableId,
      ...(game.kind === "mtt" ? { tournamentId: game.tournamentId } : {}),
      lastHandNumber: 1,
      lastPlayedAt: "2026-01-01T00:00:00.000Z",
    })),
  );
  saveGame(game);
}

describe("refusing to sign a guest in beside its account", () => {
  beforeEach(() => {
    process.env.APP_ORIGIN = "https://plutonpoker.com";
    Store._reset();
  });

  beforeEach(async () => {
    testDataDir = await createTempDataDir();
    process.env.DATA_DIR = testDataDir;
    Store.initialize();
    clearEmailSignInTokens();
  });

  afterEach(async () => {
    delete process.env.APP_ORIGIN;
    restoreDataDir();
    clearEmailSignInTokens();
    Store.close();
    if (existsSync(testDataDir)) {
      await rm(testDataDir, { recursive: true, force: true });
    }
  });

  it("refuses to sign a guest in to an account seated at its table, keeping the link", async () => {
    const game = PokerGame.create({ seats: 2 });
    game.id = "test-game";

    const { guestUserId, verify } = await signGuestIntoRegisteredAccount({
      users: {},
      games: new Map([[game.id, game]]),
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: (guestUserId) => {
        game.seats[0] = Seat.occupied({ id: guestUserId, name: "Guest" }, 5000);
        game.seats[1] = Seat.occupied(
          { id: "registered-user", name: "Registered" },
          5000,
        );
      },
    });

    await assert.rejects(verify(), {
      status: 409,
      body: {
        error:
          "Your account already sits at a table where you sit as a guest. Leave that seat, then open the link again.",
        status: 409,
        returnPath: "/cash/test-game",
      },
    });
    assert.equal(seatView(game, 0).player.id, guestUserId);
    assert.ok(Store.loadUser(guestUserId));

    game.seats[0] = Seat.empty();
    assert.equal((await verify()).statusCode, 200);
    assert.equal(Store.loadUser(guestUserId), null);
  });
  it("refuses a guest seated beside its account at a table that left memory", async (t) => {
    t.mock.method(console, "log", () => {});
    const games = new Map();

    const { verify } = await signGuestIntoRegisteredAccount({
      users: {},
      games,
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: (guestUserId) =>
        evictedTable("evicted", [guestUserId, "registered-user"]),
    });

    await assert.rejects(verify(), { status: 409 });
  });

  it("moves a guest's seat at a table that left memory to its account", async (t) => {
    t.mock.method(console, "log", () => {});
    const games = new Map();

    await signGuestIntoRegisteredAccount({
      users: {},
      games,
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: (guestUserId) =>
        evictedTable("evicted", [guestUserId, "someone-else"]),
    }).then(({ verify }) => verify());

    assert.equal(
      seatView(games.get("evicted"), 0).player.id,
      "registered-user",
    );
    assert.equal(seatView(games.get("evicted"), 0).disconnected, true);
  });

  it("moves a guest's seat in its table's save, so a restart does not give it back", async (t) => {
    t.mock.method(console, "log", () => {});
    const games = new Map();

    await signGuestIntoRegisteredAccount({
      users: {},
      games,
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: (guestUserId) =>
        evictedTable("saved", [guestUserId, "someone-else"]),
    }).then(({ verify }) => verify());

    const restored = loadSavedGame("saved");
    assert.ok(restored);
    assert.equal(seatView(restored, 0).player?.id, "registered-user");
  });

  it("moves a guest's seat in the save of a table in the middle of a hand", async (t) => {
    t.mock.method(console, "log", () => {});
    const game = PokerGame.create({ seats: 2 });
    const games = new Map([["mid-hand", game]]);

    await signGuestIntoRegisteredAccount({
      users: {},
      games,
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: async (guestUserId) => {
        await evictedTable("mid-hand", [guestUserId, "someone-else"], game);
        game.hand.phase = "flop";
      },
    }).then(({ verify }) => verify());

    const restored = loadSavedGame("mid-hand");
    assert.ok(restored);
    assert.equal(seatView(restored, 0).player?.id, "registered-user");
  });

  it("gives the guest's saved seat to an account that left the table in the hand in play", async (t) => {
    t.mock.method(console, "log", () => {});
    const game = PokerGame.create({ seats: 2 });
    const games = new Map([["left", game]]);

    await signGuestIntoRegisteredAccount({
      users: {},
      games,
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: async (guestUserId) => {
        await evictedTable("left", [guestUserId, "registered-user"], game);
        game.hand.phase = "flop";
        game.seats[1] = Seat.empty();
      },
    }).then(({ verify }) => verify());

    const restored = loadSavedGame("left");
    assert.ok(restored);
    assert.equal(seatView(restored, 0).player?.id, "registered-user");
    assert.equal(seatView(restored, 1).empty, true);
  });

  it("leaves the tables of a running MTT out, as they are not restored", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const games = new Map();

    await signGuestIntoRegisteredAccount({
      users: {},
      games,
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: (guestUserId) =>
        evictedTable(
          "mtt-table",
          [guestUserId, "someone-else"],
          PokerGame.createMttTable({
            tournamentId: "mtt1",
            tableName: "Table 1",
            startTime: "2026-01-01T00:00:00.000Z",
          }),
        ),
    }).then(({ verify }) => verify());

    assert.equal(games.size, 0);
    assert.equal(errors.mock.callCount(), 0);
  });

  it("asks a guest seated beside its account in a tournament under way to sign in once it is over", async () => {
    const game = PokerGame.createTournament({ seats: 2 });
    game.id = "test-sitngo";
    game.handNumber = 1;

    const { verify } = await signGuestIntoRegisteredAccount({
      users: {},
      games: new Map([[game.id, game]]),
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: (guestUserId) => {
        game.seats[0] = Seat.occupied({ id: guestUserId, name: "Guest" }, 5000);
        game.seats[1] = Seat.occupied(
          { id: "registered-user", name: "Registered" },
          5000,
        );
      },
    });

    await assert.rejects(verify(), {
      status: 409,
      message:
        "Your account already plays at a table where you play as a guest. Sign in again once that game is over.",
    });
  });

  it("signs a guest in beside its account at a finished tournament, leaving the guest its seat", async () => {
    const game = PokerGame.createTournament({ seats: 2 });
    game.id = "test-sitngo";
    game.handNumber = 3;

    const { guestUserId, verify } = await signGuestIntoRegisteredAccount({
      users: {},
      games: new Map([[game.id, game]]),
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: (guestUserId) => {
        game.seats[0] = Seat.occupied({ id: guestUserId, name: "Guest" }, 0);
        game.seats[1] = Seat.occupied(
          { id: "registered-user", name: "Registered" },
          10000,
        );
        if (game.tournament) game.tournament.winner = 1;
      },
    });

    assert.equal((await verify()).statusCode, 200);
    assert.equal(seatView(game, 0).player.id, guestUserId);
    assert.equal(seatView(game, 1).player.id, "registered-user");
  });

  it("moves a guest's seat at a finished tournament the account did not play", async () => {
    const game = PokerGame.createTournament({ seats: 2 });
    game.id = "test-sitngo";
    game.handNumber = 3;

    await signGuestIntoRegisteredAccount({
      users: {},
      games: new Map([[game.id, game]]),
      clientConnections: new Map(),
      broadcast: () => {},
      prepare: (guestUserId) => {
        game.seats[0] = Seat.occupied(
          { id: guestUserId, name: "Guest" },
          10000,
        );
        game.seats[1] = Seat.occupied({ id: "someone-else" }, 0);
        if (game.tournament) game.tournament.winner = 0;
      },
    }).then(({ verify }) => verify());

    assert.equal(seatView(game, 0).player.id, "registered-user");
  });
});
