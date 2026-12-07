import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHandRecorder } from "../../src/backend/hand-recorder.js";
import { BOTS } from "../../src/backend/bot-roster.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import * as Store from "../../src/backend/store.js";
import { readRecordedHandsSync } from "../../src/backend/poker/hand-history/io.js";
import { seatView, spectatorView } from "./poker/test-helpers.js";
import {
  loadSavedGame,
  saveLeavingMemory,
} from "../../src/backend/poker/saved-game.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";

/** @typedef {import("../../src/backend/poker/game.js").BroadcastMessage} BroadcastMessage */

const BOT_ID = /** @type {(typeof BOTS)[number]} */ (BOTS[0]).player.id;

/**
 * @param {import("../../src/backend/poker/game.js").Game} game
 * @param {import("../../src/backend/id.js").Id} bigBlindId
 * @param {number} [handNumber]
 */
function playedHand(game, bigBlindId, handNumber = 1) {
  game.seats[0] = Seat.occupied({ id: "alice" }, 1000);
  game.seats[1] = Seat.occupied({ id: bigBlindId }, 1000);
  game.handNumber = handNumber;
  HandHistory.startHand(game);
  HandHistory.recordBlind(game.id, "alice", "sb", 25);
  HandHistory.recordBlind(game.id, bigBlindId, "bb", 50);
  const hand = HandHistory.captureHand(
    game,
    [{ potAmount: 75, winners: [1], awards: [{ seat: 1, amount: 75 }] }],
    handNumber,
  );
  HandHistory.clearRecorder(game.id);
  return hand;
}

describe("hand recording", () => {
  /** @type {string} */
  let dataDir;
  /** @type {BroadcastMessage[]} */
  let broadcasts;
  /** @type {ReturnType<typeof createHandRecorder>} */
  let record;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    Store._reset();
    Store.initialize();
    broadcasts = [];
    record = createHandRecorder((message) => broadcasts.push(message));
  });

  afterEach(async () => {
    Store.close();
    await rm(dataDir, { recursive: true, force: true });
    restoreDataDir();
  });

  it("indexes a hand for the people who played it but not for bots", async () => {
    const game = PokerGame.create({ kind: "cash" });

    record(game, 1, playedHand(game, BOT_ID));

    assert.deepEqual(
      Store.listPlayerTables("alice").map((table) => [
        table.tableId,
        table.lastHandNumber,
      ]),
      [[game.id, 1]],
    );
    assert.deepEqual(Store.listPlayerTables(BOT_ID), []);
    assert.deepEqual(broadcasts, [
      {
        type: "history",
        gameId: game.id,
        event: "handRecorded",
        handNumber: 1,
      },
    ]);
  });

  it("indexes a hand for a player who sat it out, as it names them", async () => {
    const game = PokerGame.create({ kind: "cash" });
    game.seats[2] = Seat.occupied({ id: "carol" }, 1000, true);

    record(game, 1, playedHand(game, "bob"));

    assert.deepEqual(
      Store.listPlayerTables("carol").map((table) => table.tableId),
      [game.id],
    );
  });

  it("indexes a tournament hand under its tournament", async () => {
    const game = PokerGame.create({
      kind: "mtt",
      tournamentId: "mtt1",
      tableName: "Table 1",
    });

    record(game, 1, playedHand(game, "bob"));

    assert.deepEqual(
      Store.listPlayerTournaments("bob").map((entry) => entry.tournamentId),
      ["mtt1"],
    );
    assert.deepEqual(
      Store.listPlayerTablesForTournament("bob", "mtt1").map(
        (table) => table.tableId,
      ),
      [game.id],
    );
  });

  it("saves the game as it stood between the hand it records and the next", async () => {
    const game = PokerGame.create({ kind: "cash" });
    const hand = playedHand(game, "bob");

    record(game, 1, hand);
    game.handNumber = 2;
    game.hand.phase = "preflop";

    const saved = loadSavedGame(game.id);
    assert.ok(saved);
    assert.equal(spectatorView(saved).handNumber, 1);
    assert.equal(spectatorView(saved).hand.phase, "waiting");
  });

  it("saves a written hand's table even when indexing it fails", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const game = PokerGame.create({ kind: "cash" });
    const hand = playedHand(game, "bob");
    Store.close();

    record(game, 1, hand);
    Store.initialize();

    assert.ok(loadSavedGame(game.id));
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /hand finalization failed/,
    );
  });

  it("keeps the last save of a table whose hand it cannot write", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const game = PokerGame.create({ kind: "cash" });
    record(game, 1, playedHand(game, "bob"));
    await rm(join(dataDir, `${game.id}.ohh`));
    await mkdir(join(dataDir, `${game.id}.ohh`));
    game.handNumber = 2;

    record(game, 2, playedHand(game, "bob"));

    assert.equal(loadSavedGame(game.id)?.handNumber, 1);
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /hand finalization failed/,
    );
  });

  it("keeps the chips of a hand it cannot write in the save the table leaves memory with", async (t) => {
    t.mock.method(console, "error", () => {});
    const game = PokerGame.create({ kind: "cash" });
    record(game, 1, playedHand(game, "bob"));
    await rm(join(dataDir, `${game.id}.ohh`));
    await mkdir(join(dataDir, `${game.id}.ohh`));
    const secondHand = playedHand(game, "bob", 2);
    const bob =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        game.seats[1]
      );
    bob.stack += 75;
    record(game, 2, secondHand);

    saveLeavingMemory(game);

    const saved = loadSavedGame(game.id);
    assert.ok(saved);
    assert.equal(spectatorView(saved).handNumber, 2);
    assert.equal(seatView(saved, 1).stack, 1075);
  });

  it("leaves a table whose save it cannot write to its history", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const game = PokerGame.create({ kind: "cash" });
    record(game, 1, playedHand(game, "bob"));
    await mkdir(join(dataDir, `${game.id}.game.json.tmp`));

    record(game, 2, playedHand(game, "bob"));

    assert.equal(loadSavedGame(game.id), undefined);
    assert.equal(readRecordedHandsSync(game.id).length, 2);
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /game save failed/,
    );
  });

  it("logs a hand it cannot write and indexes nothing", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const game = PokerGame.create({ kind: "cash" });
    const hand = playedHand(game, "bob");
    const notADirectory = join(dataDir, "file");
    await writeFile(notADirectory, "");
    process.env.DATA_DIR = notADirectory;

    record(game, 1, hand);

    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      /hand finalization failed/,
    );
    assert.deepEqual(Store.listPlayerTables("alice"), []);
    assert.deepEqual(broadcasts, []);
  });
});
