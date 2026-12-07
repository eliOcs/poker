import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";
import {
  getDataDir,
  readHandsFromFile,
  readRecordedHandsSync,
  readTournamentSummary,
  readTournamentSummarySync,
  rewritePlayerIdInHandHistory,
  writeHandToFile,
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

  /**
   * @param {string} gameId
   * @param {unknown} isSittingOut
   */
  async function seatCarol(gameId, isSittingOut) {
    const file = join(dataDir, `${gameId}.ohh`);
    const carol = { id: "carol", seat: 3, name: null, starting_stack: 10 };
    const content = (await readFile(file, "utf8")).replace(
      '"players":[',
      `"players":[${JSON.stringify({ ...carol, is_sitting_out: isSittingOut })},`,
    );
    await writeFile(file, content, "utf8");
  }

  it("keeps a player sitting out of the hand", async () => {
    const gameId = await recordHand();
    await seatCarol(gameId, true);

    const [hand] = await readHandsFromFile(gameId);
    assert.equal(hand?.players[0]?.is_sitting_out, true);
    assert.equal(hand?.players[1]?.is_sitting_out, undefined);
  });

  for (const flag of [false, null]) {
    it(`reads a player whose sitting-out flag is ${flag} as dealt in`, async () => {
      const gameId = await recordHand();
      await seatCarol(gameId, flag);

      const [hand] = await readHandsFromFile(gameId);
      const [recorded] = readRecordedHandsSync(gameId);
      assert.equal(hand?.players[0]?.is_sitting_out, undefined);
      assert.equal(recorded?.players[0]?.is_sitting_out, flag ?? undefined);
    });
  }

  it("refuses a sitting-out flag that is not true or false", async () => {
    const gameId = await recordHand();
    await seatCarol(gameId, "false");

    await assert.rejects(
      readHandsFromFile(gameId),
      /→ at players\[0\]\.is_sitting_out/,
    );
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

    assert.throws(
      () => rewritePlayerIdInHandHistory("broken", "carol", "dave"),
      SyntaxError,
    );
    assert.equal(await readFile(filePath, "utf8"), content);
  });

  /**
   * Records a hand, then leaves `tail` after it as if a later write had
   * been cut short.
   * @param {string} tail
   */
  async function recordHandThenCutShort(tail) {
    const gameId = await recordHand();
    const filePath = join(dataDir, `${gameId}.ohh`);
    const recorded = await readFile(filePath, "utf8");
    const [first] = await readHandsFromFile(gameId);
    assert.ok(first);
    await writeFile(filePath, `${recorded}${tail}`, "utf8");
    const second = { ...first, game_number: `${gameId}-2` };
    return { gameId, filePath, recorded, second };
  }

  it("drops a write cut short before it writes the next hand", async () => {
    const { gameId, second } = await recordHandThenCutShort('{"ohh":{"game_n');

    writeHandToFile(gameId, second);

    const hands = readRecordedHandsSync(gameId);
    assert.deepEqual(
      hands.map((hand) => hand.handNumber),
      [1, 2],
    );
  });

  it("reads the hands before a write cut short", async () => {
    const { gameId } = await recordHandThenCutShort('{"ohh":{"game_n');

    const hands = await readHandsFromFile(gameId);

    assert.deepEqual(
      hands.map((hand) => hand.game_number),
      [`${gameId}-1`],
    );
  });

  it("reads a hand that leaves out its ante and rake as one without", async () => {
    const gameId = await recordHand();
    const file = join(dataDir, `${gameId}.ohh`);
    const content = (await readFile(file, "utf8"))
      .replace(/"ante_amount":[\d.]+,/, "")
      .replace(/,"contributed_rake":0/, "");
    await writeFile(file, content, "utf8");

    const [hand] = await readHandsFromFile(gameId);

    assert.equal(hand?.ante_amount, 0);
    assert.equal(hand?.pots[0]?.player_wins[0]?.contributed_rake, 0);
  });

  it("ends a last hand that lost only its separator before it writes the next", async () => {
    const { gameId, filePath, recorded, second } =
      await recordHandThenCutShort("");
    await writeFile(filePath, recorded.trimEnd(), "utf8");

    writeHandToFile(gameId, second);

    assert.equal(readRecordedHandsSync(gameId).length, 2);
  });

  it("drops a first hand cut short before it writes the next", async () => {
    const { gameId, filePath, second } = await recordHandThenCutShort("");
    await writeFile(filePath, '{"ohh":{"game_n', "utf8");

    writeHandToFile(gameId, second);

    const hands = readRecordedHandsSync(gameId);
    assert.deepEqual(
      hands.map((hand) => hand.handNumber),
      [2],
    );
  });

  it("writes a hand into an empty history file", async () => {
    const { gameId, filePath, second } = await recordHandThenCutShort("");
    await writeFile(filePath, "", "utf8");

    writeHandToFile(gameId, second);

    assert.equal(readRecordedHandsSync(gameId).length, 1);
  });

  it("refuses to write after a last record that is not a hand", async () => {
    const { gameId, filePath, second } =
      await recordHandThenCutShort('{"ohh":{}}');
    const content = await readFile(filePath, "utf8");

    assert.throws(() => writeHandToFile(gameId, second), /game_number/);
    assert.equal(await readFile(filePath, "utf8"), content);
  });

  it("drops a write cut short when it renames a player", async () => {
    const { gameId, filePath, recorded } =
      await recordHandThenCutShort('{"ohh":');

    assert.equal(rewritePlayerIdInHandHistory(gameId, "alice", "dave"), true);
    assert.equal(
      await readFile(filePath, "utf8"),
      recorded.replaceAll('"alice"', '"dave"'),
    );
  });

  it("drops a write cut short even when it renames no one", async () => {
    const { gameId, filePath, recorded } =
      await recordHandThenCutShort('{"ohh":');

    assert.equal(rewritePlayerIdInHandHistory(gameId, "carol", "dave"), true);
    assert.equal(await readFile(filePath, "utf8"), recorded);
  });

  it("renames a player in a last hand that lost only its separator", async () => {
    const { gameId, filePath, recorded } = await recordHandThenCutShort("");
    await writeFile(filePath, recorded.trimEnd(), "utf8");

    assert.equal(rewritePlayerIdInHandHistory(gameId, "alice", "dave"), true);
    assert.equal(
      await readFile(filePath, "utf8"),
      recorded.replaceAll('"alice"', '"dave"'),
    );
  });

  it("leaves a file alone when one of its hands is not a valid hand", async () => {
    const { gameId, filePath } = await recordHandThenCutShort("");
    const content = `${await readFile(filePath, "utf8")}{"ohh":{}}\n\n`;
    await writeFile(filePath, content, "utf8");

    assert.throws(
      () => rewritePlayerIdInHandHistory(gameId, "alice", "dave"),
      /game_number/,
    );
    assert.equal(await readFile(filePath, "utf8"), content);
  });

  it("leaves a file alone when the player to rename never played in it", async () => {
    const gameId = await recordHand();

    assert.equal(rewritePlayerIdInHandHistory(gameId, "carol", "dave"), false);
  });
});
