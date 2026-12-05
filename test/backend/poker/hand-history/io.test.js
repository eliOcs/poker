import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";
import {
  getDataDir,
  readHandsFromFile,
  readTournamentSummary,
  readTournamentSummarySync,
  rewritePlayerIdInHandHistory,
  writeTournamentSummary,
} from "../../../../src/backend/poker/hand-history/io.js";
import { finishedSummary } from "../../finished-summary.js";
import * as Game from "../../../../src/backend/poker/game.js";
import * as Seat from "../../../../src/backend/poker/seat.js";
import { createTempDataDir, restoreDataDir } from "../../temp-data-dir.js";

/** @type {string} */
let dataDir;

/**
 * @param {import('../../../../src/backend/poker/hand-history/index.js').PotResult[]} [potResults]
 */
async function recordHand(
  potResults = [
    {
      potAmount: 75,
      winners: [1],
      winningHand: undefined,
      winningCards: undefined,
      awards: [{ seat: 1, amount: 75 }],
    },
  ],
) {
  const game = Game.create({ seats: 6 });
  game.seats[0] = Seat.occupied({ id: "alice" }, 1000);
  game.seats[1] = Seat.occupied({ id: "bob" }, 1000);
  game.handNumber = 1;
  HandHistory.startHand(game);
  HandHistory.recordBlind(game.id, "alice", "sb", 25);
  HandHistory.recordBlind(game.id, "bob", "bb", 50);
  await HandHistory.finalizeHand(game, potResults);
  HandHistory.clearRecorder(game.id);
  return game.id;
}

describe("hand history files", () => {
  beforeEach(async () => {
    dataDir = join(await createTempDataDir(), "not", "yet", "made");
    process.env.DATA_DIR = dataDir;
  });

  afterEach(async () => {
    restoreDataDir();
    await rm(join(dataDir, "..", "..", ".."), { recursive: true, force: true });
  });

  it("keeps files in data/ unless DATA_DIR points elsewhere", () => {
    delete process.env.DATA_DIR;
    assert.equal(getDataDir(), "data");
  });

  it("creates the data directory for the first hand it writes", async () => {
    const gameId = await recordHand();

    assert.equal((await readHandsFromFile(gameId)).length, 1);
  });

  it("reads no hands or summary for a game that has none", async () => {
    assert.deepEqual(await readHandsFromFile("nothing-here"), []);
    assert.equal(readTournamentSummarySync("nothing-here"), undefined);
  });

  it("keeps the cards that won a pot", async () => {
    const winningCards = ["As", "Ah", "Kd", "Qc", "9h"];
    const gameId = await recordHand([
      {
        potAmount: 75,
        winners: [0],
        winningHand: undefined,
        winningCards,
        awards: [{ seat: 0, amount: 75 }],
      },
    ]);

    const [hand] = await readHandsFromFile(gameId);
    assert.deepEqual(hand?.pots[0]?.winning_cards, winningCards);
  });

  it("refuses a tournament summary file that is not JSON", async () => {
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, "broken.ots"), "{", "utf8");

    await assert.rejects(readTournamentSummary("broken"), SyntaxError);
    assert.throws(() => readTournamentSummarySync("broken"), SyntaxError);
  });

  it("fails to read a tournament summary its file system cannot read", async () => {
    await mkdir(join(dataDir, "unreadable.ots"), { recursive: true });

    await assert.rejects(readTournamentSummary("unreadable"), {
      code: "EISDIR",
    });
    assert.throws(() => readTournamentSummarySync("unreadable"), {
      code: "EISDIR",
    });
  });

  it("refuses a tournament summary that belongs to another tournament", async () => {
    await writeTournamentSummary("mine", finishedSummary("theirs"));

    await assert.rejects(readTournamentSummary("mine"), /tournament_number/);
    assert.throws(() => readTournamentSummarySync("mine"), /tournament_number/);
  });

  it("leaves a file alone when renaming a player would leave a record that is not JSON", async () => {
    await mkdir(dataDir, { recursive: true });
    const filePath = join(dataDir, "broken.ohh");
    const content = '{"ohh":{"players":[{"id":"carol"}\n\n';
    await writeFile(filePath, content, "utf8");

    await assert.rejects(
      rewritePlayerIdInHandHistory("broken", "carol", "dave"),
      SyntaxError,
    );
    assert.equal(await readFile(filePath, "utf8"), content);
  });

  it("leaves a file alone when the player to rename never played in it", async () => {
    const gameId = await recordHand();

    assert.equal(
      await rewritePlayerIdInHandHistory(gameId, "carol", "dave"),
      false,
    );
  });
});
