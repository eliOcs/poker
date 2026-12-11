import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { utimesSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createUpgradeGameResolver } from "../../src/backend/upgrade-game-resolver.js";
import { BOTS } from "../../src/backend/bot-roster.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import * as User from "../../src/backend/user.js";
import { saveGame } from "../../src/backend/poker/saved-game.js";
import { seatView } from "./poker/test-helpers.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";

/**
 * @typedef {import("../../src/backend/poker/game.js").Game} Game
 * @typedef {import("../../src/backend/id.js").Id} Id
 */

const BOT_ID = /** @type {(typeof BOTS)[number]} */ (BOTS[0]).player.id;

/**
 * @param {Game} game
 * @param {Id} firstId
 * @param {Id} secondId
 */
async function writePlayedHand(game, firstId, secondId) {
  game.seats[0] = Seat.occupied({ id: firstId }, 1000);
  game.seats[1] = Seat.occupied({ id: secondId }, 1000);
  game.handNumber = 1;
  HandHistory.startHand(game);
  HandHistory.recordBlind(game.id, firstId, "sb", 25);
  HandHistory.recordBlind(game.id, secondId, "bb", 50);
  await HandHistory.finalizeHand(game, [
    { potAmount: 75, winners: [1], awards: [{ seat: 1, amount: 75 }] },
  ]);
  HandHistory.clearRecorder(game.id);
}

describe("upgrade game resolver", () => {
  /** @type {string} */
  let dataDir;
  /** @type {Map<Id, Game>} */
  let games;
  /** @type {ReturnType<typeof createUpgradeGameResolver>} */
  let resolve;
  const alice = { ...User.create(), id: "alice" };
  const bob = { ...User.create(), id: "bob" };

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    games = new Map();
    resolve = createUpgradeGameResolver(games);
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
    restoreDataDir();
  });

  it("resolves a table in memory", async () => {
    const game = PokerGame.create({ kind: "cash" });
    games.set(game.id, game);

    assert.equal(await resolve(alice, game.id), game);
  });

  it("keeps a bot table private to its learner", async () => {
    const game = PokerGame.create({ kind: "bots" });
    game.seats[0] = Seat.occupied({ id: "alice" }, 1000);
    games.set(game.id, game);

    assert.equal(await resolve(alice, game.id), game);
    assert.equal(await resolve(bob, game.id), undefined);
  });

  it("restores an evicted table from its save and keeps it", async (t) => {
    const info = t.mock.method(console, "log", () => {});
    const played = PokerGame.create({ kind: "cash" });
    await writePlayedHand(played, "alice", "bob");
    played.seats[2] = Seat.occupied({ id: "carol" }, 500);
    saveGame(played);

    const restored = await resolve(bob, played.id);

    assert.ok(restored);
    assert.equal(games.get(played.id), restored);
    assert.equal(seatView(restored, 2).player?.id, "carol");
    assert.match(String(info.mock.calls[0]?.arguments[0]), /game restored/);
  });

  it("resolves nothing for a table whose save does not fit, and logs it", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const played = PokerGame.create({ kind: "cash" });
    await writePlayedHand(played, "alice", "bob");
    await writeFile(join(dataDir, `${played.id}.game.json`), "{");

    assert.equal(await resolve(bob, played.id), undefined);
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /saved game refused/,
    );
    assert.equal(games.size, 0);
  });

  it("logs a table that has a history but no save", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const played = PokerGame.create({ kind: "cash" });
    await writePlayedHand(played, "alice", "bob");

    assert.equal(await resolve(alice, played.id), undefined);
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /saved game missing/,
    );
  });

  it("does not log a table that last played a hand longer ago than a save outlasts", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const played = PokerGame.create({ kind: "cash" });
    await writePlayedHand(played, "alice", "bob");
    const lastHand = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    utimesSync(join(dataDir, `${played.id}.ohh`), lastHand, lastHand);

    assert.equal(await resolve(alice, played.id), undefined);
    assert.equal(errors.mock.callCount(), 0);
  });

  it("gives two requests that bring back the same table the same game", async (t) => {
    t.mock.method(console, "log", () => {});
    const played = PokerGame.create({ kind: "cash" });
    saveGame(played);

    const [first, second] = await Promise.all([
      resolve(alice, played.id),
      resolve(bob, played.id),
    ]);

    assert.ok(first);
    assert.equal(second, first);
  });

  it("resolves nothing, and logs nothing, for a table that never was", async (t) => {
    const errors = t.mock.method(console, "error", () => {});

    assert.equal(await resolve(alice, "missing"), undefined);
    assert.equal(games.size, 0);
    assert.equal(errors.mock.callCount(), 0);
  });

  it("keeps an evicted bot table private to its learner", async (t) => {
    t.mock.method(console, "log", () => {});
    const played = PokerGame.create({ kind: "bots" });
    played.seats[0] = Seat.occupied({ id: "alice" }, 1000);
    played.seats[1] = Seat.occupied({ id: BOT_ID }, 1000);
    saveGame(played);

    assert.equal(await resolve(bob, played.id), undefined);
    assert.equal((await resolve(alice, played.id))?.id, played.id);
  });
});
