import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "assert";
import { rm, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";
import { rewritePlayerIdInHandHistory } from "../../../../src/backend/poker/hand-history/io.js";
import * as Game from "../../../../src/backend/poker/game.js";
import * as User from "../../../../src/backend/user.js";
import * as Player from "../../../../src/backend/poker/player.js";
import * as Seat from "../../../../src/backend/poker/seat.js";
import { createTempDataDir, restoreDataDir } from "../../temp-data-dir.js";

let testDataDir;

function createPlayer() {
  return Player.fromUser(User.create());
}

function createGameWithPlayers() {
  const game = Game.create({ seats: 6 });
  const players = [createPlayer(), createPlayer(), createPlayer()];

  game.seats[0] = Seat.occupied(players[0], 1000);
  game.seats[1] = Seat.occupied(players[1], 1000);
  game.seats[2] = Seat.occupied(players[2], 1000);

  return { game, players };
}

/**
 * @param {ReturnType<typeof Game.create>} game
 * @param {ReturnType<typeof createPlayer>[]} players
 */
async function recordFoldedHand(game, [small, big]) {
  game.handNumber++;
  HandHistory.startHand(game);
  HandHistory.recordBlind(game.id, small.id, "sb", 25);
  HandHistory.recordBlind(game.id, big.id, "bb", 50);
  HandHistory.recordAction(game.id, small.id, "fold");
  const bigSeat = game.seats.findIndex(
    (seat) => !seat.empty && seat.player.id === big.id,
  );
  return HandHistory.finalizeHand(game, [
    {
      potAmount: 75,
      winners: [bigSeat],
      winningHand: null,
      winningCards: null,
      awards: [{ seat: bigSeat, amount: 75 }],
    },
  ]);
}

describe("hand-history-view", function () {
  let testGame;

  beforeEach(function () {
    testGame = Game.create({ seats: 6 });
    HandHistory.clearRecorder(testGame.id);
  });

  afterEach(async function () {
    if (existsSync(testDataDir)) {
      await rm(testDataDir, { recursive: true });
    }
    restoreDataDir();
  });
  describe("getAllHands", function () {
    it("returns empty array for non-existent game", async function () {
      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      const hands = await HandHistory.getAllHands("nonexistent");
      assert.deepStrictEqual(hands, []);

      restoreDataDir();
    });

    it("returns all hands from file", async function () {
      const { game, players } = createGameWithPlayers();

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      // Create two hands
      await recordFoldedHand(game, players);

      await recordFoldedHand(game, players);

      const hands = await HandHistory.getAllHands(game.id);
      assert.strictEqual(hands.length, 2);
      assert.strictEqual(hands[0].game_number, `${game.id}-1`);
      assert.strictEqual(hands[1].game_number, `${game.id}-2`);

      restoreDataDir();
    });
  });

  describe("file operations", function () {
    it("writes hand to .ohh file", async function () {
      const { game, players } = createGameWithPlayers();

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordBlind(game.id, players[0].id, "sb", 25);
      HandHistory.recordBlind(game.id, players[1].id, "bb", 50);

      await HandHistory.finalizeHand(game, []);

      // Verify file exists and contains valid JSON
      const filePath = `${testDataDir}/${game.id}.ohh`;
      assert.ok(existsSync(filePath));

      const content = await readFile(filePath, "utf8");
      const lines = content.split("\n\n").filter(Boolean);
      assert.strictEqual(lines.length, 1);

      const parsed = JSON.parse(lines[0]);
      assert.ok(parsed.ohh);
      assert.strictEqual(parsed.ohh.spec_version, "1.4.7");
      assert.strictEqual(parsed.ohh.site_name, "Pluton Poker");

      restoreDataDir();
    });

    it("rejects a stored hand whose seats cannot be placed at its table", async function () {
      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;
      const hand = {
        game_number: "badseats-1",
        dealer_seat: 9,
        players: [{ id: "p1", seat: 9, name: "Alice", starting_stack: 100 }],
        rounds: [],
        pots: [],
      };
      await writeFile(
        `${testDataDir}/badseats.ohh`,
        `${JSON.stringify({ ohh: hand })}\n\n`,
      );

      await assert.rejects(
        HandHistory.getAllHands("badseats"),
        /invalid table_size in badseats-1/,
      );
      await writeFile(
        `${testDataDir}/badseats.ohh`,
        `${JSON.stringify({ ohh: { ...hand, table_size: 6 } })}\n\n`,
      );
      await assert.rejects(
        HandHistory.getAllHands("badseats"),
        /invalid dealer_seat in badseats-1/,
      );

      restoreDataDir();
    });

    it("rejects a stored hand whose board holds something other than a card", async function () {
      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;
      const hand = {
        game_number: "badboard-1",
        table_size: 6,
        dealer_seat: 1,
        players: [{ id: "p1", seat: 1, name: "Alice", starting_stack: 100 }],
        rounds: [{ id: 1, street: "Flop", cards: ["Qs", ["7d"], "2c"] }],
        pots: [],
      };
      await writeFile(
        `${testDataDir}/badboard.ohh`,
        `${JSON.stringify({ ohh: hand })}\n\n`,
      );

      await assert.rejects(
        HandHistory.getAllHands("badboard"),
        /invalid card 7d in badboard-1/,
      );
      await writeFile(
        `${testDataDir}/badboard.ohh`,
        `${JSON.stringify({ ohh: { ...hand, rounds: [{ ...hand.rounds[0], cards: false }] } })}\n\n`,
      );
      await assert.rejects(
        HandHistory.getAllHands("badboard"),
        /invalid cards false in badboard-1/,
      );

      restoreDataDir();
    });

    it("numbers seats from 1 in the file and from 0 once read back", async function () {
      const { game, players } = createGameWithPlayers();
      game.button = 1;

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      await recordFoldedHand(game, players);

      const content = await readFile(`${testDataDir}/${game.id}.ohh`, "utf8");
      const { ohh } = JSON.parse(content);
      assert.strictEqual(ohh.dealer_seat, 2);
      assert.deepStrictEqual(
        ohh.players.map((p) => p.seat),
        [1, 2, 3],
      );

      const [hand] = await HandHistory.getAllHands(game.id);
      assert.strictEqual(hand.dealer_seat, 1);
      assert.deepStrictEqual(
        hand.players.map((p) => p.seat),
        [0, 1, 2],
      );

      restoreDataDir();
    });

    it("appends multiple hands to same file", async function () {
      const { game, players } = createGameWithPlayers();

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      // First hand
      await recordFoldedHand(game, players);

      // Second hand
      await recordFoldedHand(game, players);

      const content = await readFile(`${testDataDir}/${game.id}.ohh`, "utf8");
      const lines = content.split("\n\n").filter(Boolean);
      assert.strictEqual(lines.length, 2);

      const hand1 = JSON.parse(lines[0]).ohh;
      const hand2 = JSON.parse(lines[1]).ohh;
      assert.strictEqual(hand1.game_number, `${game.id}-1`);
      assert.strictEqual(hand2.game_number, `${game.id}-2`);

      restoreDataDir();
    });

    it("rewrites player ids in persisted hand history", async function () {
      const { game, players } = createGameWithPlayers();

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordBlind(game.id, players[0].id, "sb", 25);
      HandHistory.recordBlind(game.id, players[1].id, "bb", 50);
      HandHistory.recordAction(game.id, players[0].id, "call", 50);
      await HandHistory.finalizeHand(game, [
        {
          visibleSeats: [0, 1],
          potAmount: 100,
          winners: [0],
          winningHand: null,
          awards: [{ seat: 0, amount: 100 }],
        },
      ]);

      const changed = rewritePlayerIdInHandHistory(
        game.id,
        players[0].id,
        "registered-player",
      );
      assert.equal(changed, true);

      const hands = await HandHistory.getAllHands(game.id);
      assert.equal(hands[0].players[0].id, "registered-player");
      assert.equal(
        hands[0].rounds[0].actions.some(
          (action) => action.player_id === "registered-player",
        ),
        true,
      );
      assert.equal(
        hands[0].pots[0].player_wins[0].player_id,
        "registered-player",
      );

      restoreDataDir();
    });

    it("keeps the guest's id in a hand where the account sat too", async function () {
      const { game, players } = createGameWithPlayers();
      const [guest, account, other] = players;
      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;
      await recordFoldedHand(game, [guest, account]);
      game.seats[1] = Seat.empty();
      await recordFoldedHand(game, [guest, other]);

      rewritePlayerIdInHandHistory(game.id, guest.id, account.id);

      const [shared, guestOnly] = await HandHistory.getAllHands(game.id);
      assert.deepEqual(
        shared?.players.map((player) => player.id),
        [guest.id, account.id, other.id],
      );
      assert.deepEqual(
        guestOnly?.players.map((player) => player.id),
        [account.id, other.id],
      );
      restoreDataDir();
    });

    it("changes nothing when every hand of the guest seats the account too", async function () {
      const { game, players } = createGameWithPlayers();
      const [guest, account] = players;
      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;
      await recordFoldedHand(game, [guest, account]);
      const filePath = `${testDataDir}/${game.id}.ohh`;
      const content = await readFile(filePath, "utf8");

      assert.equal(
        rewritePlayerIdInHandHistory(game.id, guest.id, account.id),
        false,
      );
      assert.equal(await readFile(filePath, "utf8"), content);
      restoreDataDir();
    });

    it("throws when rewriting hand history to the same player id", async function () {
      const { game, players } = createGameWithPlayers();

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      await recordFoldedHand(game, players);

      assert.throws(
        () =>
          rewritePlayerIdInHandHistory(game.id, players[0].id, players[0].id),
        /same player id/,
      );

      restoreDataDir();
    });
  });
});
