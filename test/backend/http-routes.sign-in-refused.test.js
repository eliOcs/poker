import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { clearEmailSignInTokens } from "../../src/backend/sign-in.js";
import * as Store from "../../src/backend/store.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { seatView } from "./poker/test-helpers.js";
import { signGuestIntoRegisteredAccount } from "./sign-in-test-helpers.js";

/** @type {string} */
let testDataDir;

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
