import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { createUpgradeGameResolver } from "../../src/backend/upgrade-game-resolver.js";
import { BOTS } from "../../src/backend/bot-roster.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import * as User from "../../src/backend/user.js";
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

  it("rebuilds an evicted table from its hand history and keeps it", async (t) => {
    const info = t.mock.method(console, "log", () => {});
    const played = PokerGame.create({ kind: "cash" });
    await writePlayedHand(played, "alice", "bob");

    const recovered = await resolve(bob, played.id);

    assert.equal(recovered?.id, played.id);
    assert.equal(games.get(played.id), recovered);
    assert.match(
      String(info.mock.calls[0]?.arguments[0]),
      /game recovered from hand history/,
    );
  });

  it("gives two requests that bring back the same table the same game", async (t) => {
    t.mock.method(console, "log", () => {});
    const played = PokerGame.create({ kind: "cash" });
    await writePlayedHand(played, "alice", "bob");

    const [first, second] = await Promise.all([
      resolve(alice, played.id),
      resolve(bob, played.id),
    ]);

    assert.ok(first);
    assert.equal(second, first);
  });

  it("resolves nothing for a table without a history", async () => {
    assert.equal(await resolve(alice, "missing"), undefined);
    assert.equal(games.size, 0);
  });

  it("logs a history it cannot rebuild a table from", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const played = PokerGame.createMttTable({
      tournamentId: "mtt1",
      tableName: "Table 1",
      startTime: "2026-01-01T00:00:00.000Z",
    });
    await writePlayedHand(played, "alice", "bob");

    assert.equal(await resolve(alice, played.id), undefined);
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /game recovery failed/,
    );
    assert.equal(games.size, 0);
  });

  it("keeps an evicted bot table private to its learner", async () => {
    const played = PokerGame.create({ kind: "bots" });
    await writePlayedHand(played, "alice", BOT_ID);

    assert.equal(await resolve(bob, played.id), undefined);
    assert.equal((await resolve(alice, played.id))?.id, played.id);
  });
});
