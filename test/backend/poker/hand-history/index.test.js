import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "assert";
import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";
import * as Game from "../../../../src/backend/poker/game.js";
import * as User from "../../../../src/backend/user.js";
import * as Player from "../../../../src/backend/poker/player.js";
import * as Seat from "../../../../src/backend/poker/seat.js";
import * as Tournament from "../../../../src/shared/tournament.js";
import { createTempDataDir, restoreDataDir } from "../../temp-data-dir.js";

let testDataDir;

/** Helper to create a test player */
function createPlayer() {
  return Player.fromUser(User.create());
}

// Helper to create a game with players
function createGameWithPlayers() {
  const game = Game.create({ seats: 6 });
  const players = [createPlayer(), createPlayer(), createPlayer()];

  // Seat players
  game.seats[0] = Seat.occupied(players[0], 1000);
  game.seats[1] = Seat.occupied(players[1], 1000);
  game.seats[2] = Seat.occupied(players[2], 1000);

  return { game, players };
}

describe("hand-history", function () {
  let testGame;

  beforeEach(function () {
    // Create a fresh game for each test
    testGame = Game.create({ seats: 6 });
    // Clear cache and recorders before each test
    HandHistory.clearRecorder(testGame.id);
  });

  afterEach(async function () {
    // Clean up test data directory
    if (existsSync(testDataDir)) {
      await rm(testDataDir, { recursive: true });
    }
    restoreDataDir();
  });

  describe("getRecorder", function () {
    it("creates a new recorder for a game", function () {
      const recorder = HandHistory.getRecorder(testGame.id);

      assert.strictEqual(recorder.gameId, testGame.id);
      assert.deepStrictEqual(recorder.actions, []);
    });

    it("returns same recorder for same game", function () {
      const r1 = HandHistory.getRecorder(testGame.id);
      const r2 = HandHistory.getRecorder(testGame.id);

      assert.strictEqual(r1, r2);
    });
  });

  describe("startHand", function () {
    it("records each hand under the game's hand number", function () {
      const { game } = createGameWithPlayers();

      game.handNumber++;
      HandHistory.startHand(game);
      assert.strictEqual(
        HandHistory.captureHand(game).game_number,
        `${game.id}-1`,
      );

      game.handNumber++;
      HandHistory.startHand(game);
      assert.strictEqual(
        HandHistory.captureHand(game).game_number,
        `${game.id}-2`,
      );
    });

    it("captures players at hand start", function () {
      const { game, players } = createGameWithPlayers();

      game.handNumber++;
      HandHistory.startHand(game);
      const recorder = HandHistory.getRecorder(game.id);

      assert.strictEqual(recorder.players.length, 3);
      assert.strictEqual(recorder.players[0].id, players[0].id);
      assert.strictEqual(recorder.players[1].id, players[1].id);
      assert.strictEqual(recorder.players[2].id, players[2].id);
    });

    it("includes sitting out players who already posted a blind", function () {
      const { game, players } = createGameWithPlayers();
      Seat.sitOut(game.seats[1]);
      game.seats[1].stack -= 25;
      game.seats[1].bet = 25; // Simulate posted blind before history start

      game.handNumber++;
      HandHistory.startHand(game);
      const recorder = HandHistory.getRecorder(game.id);

      assert.strictEqual(recorder.players.length, 3);
      assert.strictEqual(recorder.players[1].id, players[1].id);
      assert.strictEqual(recorder.players[1].starting_stack, 1000);
    });

    it("records parent tournament metadata for MTT table hands", async function () {
      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      const players = [createPlayer(), createPlayer()];
      const game = Game.createMttTable({
        tournamentId: "mtt123",
        tournamentName: "Friday Deepstack",
        tableName: "Table 1",
        startTime: "2026-03-14T12:00:00.000Z",
        level: 2,
        speed: "semi-turbo",
      });
      game.seats[0] = Seat.occupied(players[0], Tournament.INITIAL_STACK);
      game.seats[1] = Seat.occupied(players[1], Tournament.INITIAL_STACK);
      game.handNumber = 1;

      HandHistory.startHand(game);
      const hand = await HandHistory.finalizeHand(game, [], 1);

      assert.equal(hand.table_name, "Table 1");
      assert.equal(hand.tournament_info?.tournament_number, "mtt123");
      assert.equal(hand.tournament_info?.name, "Friday Deepstack");
      assert.equal(hand.tournament_info?.type, "MTT");
      assert.deepEqual(hand.tournament_info?.flags, []);
      assert.deepEqual(hand.tournament_info?.speed, {
        type: "Semi-Turbo",
        round_time: 900,
      });
    });
  });

  describe("recordAction", function () {
    it("records betting actions with correct format", function () {
      const { game, players } = createGameWithPlayers();

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordAction(game.id, players[0].id, "raise", 100, false);

      const recorder = HandHistory.getRecorder(game.id);
      assert.strictEqual(recorder.actions.length, 1);
      assert.strictEqual(recorder.actions[0].action, "Raise");
      assert.strictEqual(recorder.actions[0].amount, 100);
      assert.strictEqual(recorder.actions[0].is_allin, false);
    });

    it("increments action number", function () {
      const { game, players } = createGameWithPlayers();

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordAction(game.id, players[0].id, "check");
      HandHistory.recordAction(game.id, players[1].id, "bet", 50);
      HandHistory.recordAction(game.id, players[0].id, "fold");

      const recorder = HandHistory.getRecorder(game.id);
      assert.strictEqual(recorder.actions[0].action_number, 1);
      assert.strictEqual(recorder.actions[1].action_number, 2);
      assert.strictEqual(recorder.actions[2].action_number, 3);
    });
  });

  describe("recordBlind", function () {
    it("records small blind", function () {
      const { game, players } = createGameWithPlayers();

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordBlind(game.id, players[0].id, "sb", 25);

      const recorder = HandHistory.getRecorder(game.id);
      assert.strictEqual(recorder.actions[0].action, "Post SB");
      assert.strictEqual(recorder.actions[0].amount, 25);
    });

    it("records big blind", function () {
      const { game, players } = createGameWithPlayers();

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordBlind(game.id, players[1].id, "bb", 50);

      const recorder = HandHistory.getRecorder(game.id);
      assert.strictEqual(recorder.actions[0].action, "Post BB");
      assert.strictEqual(recorder.actions[0].amount, 50);
    });
  });

  describe("recordDealtCards", function () {
    it("records dealt cards in OHH format", function () {
      const { game, players } = createGameWithPlayers();

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordDealtCards(game.id, players[0].id, ["Ah", "Ks"]);

      const recorder = HandHistory.getRecorder(game.id);
      assert.strictEqual(recorder.actions[0].action, "Dealt Cards");
      assert.deepStrictEqual(recorder.actions[0].cards, ["Ah", "Ks"]);
    });
  });

  describe("recordStreet", function () {
    it("records street with board cards", function () {
      const { game } = createGameWithPlayers();

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordStreet(game.id, "flop", ["Qh", "Jc", "2d"]);

      const recorder = HandHistory.getRecorder(game.id);
      assert.strictEqual(recorder.currentStreet, "Flop");
      assert.deepStrictEqual(recorder.boardByStreet.get("Flop"), [
        "Qh",
        "Jc",
        "2d",
      ]);
    });

    it("stores a copy of board cards to prevent mutation", function () {
      const { game } = createGameWithPlayers();

      game.handNumber++;
      HandHistory.startHand(game);

      // Simulate how the game deals cards - using a mutable array
      const boardCards = ["Qh", "Jc", "2d"];
      HandHistory.recordStreet(game.id, "flop", boardCards);

      // Simulate turn and river being added to the same array
      boardCards.push("Tc");
      HandHistory.recordStreet(game.id, "turn", [boardCards[3]]);

      boardCards.push("3h");
      HandHistory.recordStreet(game.id, "river", [boardCards[4]]);

      // Verify flop still only has 3 cards (not 5)
      const recorder = HandHistory.getRecorder(game.id);
      assert.deepStrictEqual(recorder.boardByStreet.get("Flop"), [
        "Qh",
        "Jc",
        "2d",
      ]);
      assert.deepStrictEqual(recorder.boardByStreet.get("Turn"), ["Tc"]);
      assert.deepStrictEqual(recorder.boardByStreet.get("River"), ["3h"]);
    });

    it("groups actions by street correctly", async function () {
      const { game, players } = createGameWithPlayers();

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      game.handNumber++;
      HandHistory.startHand(game);

      // Preflop: blinds and dealt cards
      HandHistory.recordBlind(game.id, players[0].id, "sb", 25);
      HandHistory.recordBlind(game.id, players[1].id, "bb", 50);
      HandHistory.recordDealtCards(game.id, players[0].id, ["Ah", "Kh"]);
      HandHistory.recordDealtCards(game.id, players[1].id, ["Qc", "Jc"]);
      HandHistory.recordAction(game.id, players[0].id, "call", 50);
      HandHistory.recordAction(game.id, players[1].id, "check");

      // Flop
      HandHistory.recordStreet(game.id, "flop", ["Qh", "Jd", "2s"]);
      HandHistory.recordAction(game.id, players[1].id, "check");
      HandHistory.recordAction(game.id, players[0].id, "bet", 50);
      HandHistory.recordAction(game.id, players[1].id, "call", 50);

      // Turn
      HandHistory.recordStreet(game.id, "turn", ["Tc"]);
      HandHistory.recordAction(game.id, players[1].id, "check");
      HandHistory.recordAction(game.id, players[0].id, "check");

      // River
      HandHistory.recordStreet(game.id, "river", ["3h"]);
      HandHistory.recordAction(game.id, players[1].id, "bet", 100);
      HandHistory.recordAction(game.id, players[0].id, "call", 100);

      // Showdown
      HandHistory.recordStreet(game.id, "showdown");
      HandHistory.recordShowdown(game.id, players[0].id, ["Ah", "Kh"], true);
      HandHistory.recordShowdown(game.id, players[1].id, ["Qc", "Jc"], true);

      const hand = await HandHistory.finalizeHand(game, [
        {
          visibleSeats: [0, 1],
          potAmount: 400,
          winners: [1],
          winningHand: null,
          awards: [{ seat: 1, amount: 400 }],
        },
      ]);

      // Should have 5 rounds: Preflop, Flop, Turn, River, Showdown
      assert.strictEqual(hand.rounds.length, 5);
      assert.strictEqual(hand.rounds[0].street, "Preflop");
      assert.strictEqual(hand.rounds[1].street, "Flop");
      assert.strictEqual(hand.rounds[2].street, "Turn");
      assert.strictEqual(hand.rounds[3].street, "River");
      assert.strictEqual(hand.rounds[4].street, "Showdown");

      // Check board cards
      assert.deepStrictEqual(hand.rounds[1].cards, ["Qh", "Jd", "2s"]);
      assert.deepStrictEqual(hand.rounds[2].cards, ["Tc"]);
      assert.deepStrictEqual(hand.rounds[3].cards, ["3h"]);

      // Check flop actions
      const flopActions = hand.rounds[1].actions;
      assert.strictEqual(flopActions.length, 3);
      assert.strictEqual(flopActions[0].action, "Check");
      assert.strictEqual(flopActions[1].action, "Bet");
      assert.strictEqual(flopActions[2].action, "Call");

      // Check showdown actions
      const showdownActions = hand.rounds[4].actions;
      assert.strictEqual(showdownActions.length, 2);
      assert.strictEqual(showdownActions[0].action, "Shows Cards");
      assert.strictEqual(showdownActions[1].action, "Shows Cards");

      restoreDataDir();
    });

    it("does not create duplicate rounds when a player voluntarily shows cards mid-hand", async function () {
      // Regression test: a folded player showing cards during the flop used to
      // insert a spurious 'Showdown' round, causing buildRounds to create a
      // duplicate 'Flop' round with the same board cards (8 cards on board).
      const { game, players } = createGameWithPlayers();

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      game.handNumber++;
      HandHistory.startHand(game);

      // Preflop: player1 folds, player2 and player3 continue
      HandHistory.recordBlind(game.id, players[0].id, "sb", 25);
      HandHistory.recordBlind(game.id, players[1].id, "bb", 50);
      HandHistory.recordDealtCards(game.id, players[0].id, ["Ah", "Kh"]);
      HandHistory.recordDealtCards(game.id, players[1].id, ["Qc", "Jc"]);
      HandHistory.recordDealtCards(game.id, players[2].id, ["Ts", "9s"]);
      HandHistory.recordAction(game.id, players[0].id, "fold");
      HandHistory.recordAction(game.id, players[2].id, "call", 50);
      HandHistory.recordAction(game.id, players[1].id, "check");

      // Flop: player1 (folded) voluntarily shows a card mid-flop
      HandHistory.recordStreet(game.id, "flop", ["Th", "Qh", "Jd"]);
      HandHistory.recordAction(game.id, players[1].id, "check");
      // player1 shows a card - this must NOT insert a Showdown round
      HandHistory.recordShowdown(game.id, players[0].id, ["Ah"], true);
      HandHistory.recordAction(game.id, players[2].id, "check");

      // Turn and river
      HandHistory.recordStreet(game.id, "turn", ["8c"]);
      HandHistory.recordAction(game.id, players[1].id, "check");
      HandHistory.recordAction(game.id, players[2].id, "check");
      HandHistory.recordStreet(game.id, "river", ["7h"]);
      HandHistory.recordAction(game.id, players[1].id, "check");
      HandHistory.recordAction(game.id, players[2].id, "check");

      HandHistory.recordStreet(game.id, "showdown");
      HandHistory.recordShowdown(game.id, players[1].id, ["Qc", "Jc"], true);
      HandHistory.recordShowdown(game.id, players[2].id, ["Ts", "9s"], true);

      const hand = await HandHistory.finalizeHand(game, [
        {
          potAmount: 100,
          winners: [2],
          winningHand: { name: "straight", of: "Q" },
          winningCards: ["Ts", "9s", "Th", "Qh", "Jd"],
          awards: [{ seat: 2, amount: 100 }],
        },
      ]);

      // Should have exactly 5 rounds: Preflop, Flop, Turn, River, Showdown
      assert.strictEqual(hand.rounds.length, 5, "should have exactly 5 rounds");
      assert.strictEqual(hand.rounds[0].street, "Preflop");
      assert.strictEqual(hand.rounds[1].street, "Flop");
      assert.strictEqual(hand.rounds[2].street, "Turn");
      assert.strictEqual(hand.rounds[3].street, "River");
      assert.strictEqual(hand.rounds[4].street, "Showdown");

      // Board should have exactly 5 cards (no duplicate flop)
      let totalBoardCards = 0;
      for (const round of hand.rounds) {
        if (round.cards) totalBoardCards += round.cards.length;
      }
      assert.strictEqual(totalBoardCards, 5, "board must have exactly 5 cards");

      // The voluntary show should appear in the Flop round, not a Showdown round
      const flopActions = hand.rounds[1].actions;
      const showAction = flopActions.find((a) => a.action === "Shows Cards");
      assert.ok(showAction, "voluntary show should appear in the Flop round");

      restoreDataDir();
    });

    it("records split pot win amounts correctly with remainder", async function () {
      const { game, players } = createGameWithPlayers();
      // Add a third player
      game.seats[2] = {
        empty: false,
        player: { id: "player3", name: "Player 3" },
        cards: [],
        stack: 4900,
        bet: 0,
        presence: { kind: "playing" },
      };
      players.push(game.seats[2].player);

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordBlind(game.id, players[0].id, "sb", 25);
      HandHistory.recordBlind(game.id, players[1].id, "bb", 50);
      HandHistory.recordDealtCards(game.id, players[0].id, ["Ah", "Kh"]);
      HandHistory.recordDealtCards(game.id, players[1].id, ["As", "Ks"]);
      HandHistory.recordDealtCards(game.id, players[2].id, ["Ad", "Kd"]);

      // 3-way split of 100 cents = 34 + 33 + 33
      const hand = await HandHistory.finalizeHand(game, [
        {
          potAmount: 100,
          winners: [0, 1, 2],
          winningHand: null,
          winningCards: null,
          awards: [
            { seat: 0, amount: 34 }, // First winner gets remainder
            { seat: 1, amount: 33 },
            { seat: 2, amount: 33 },
          ],
        },
      ]);

      assert.ok(hand);

      // Verify the win amounts are correct (in dollars)
      const wins = hand.pots[0].player_wins;
      assert.strictEqual(wins[0].win_amount, 0.34); // 34 cents
      assert.strictEqual(wins[1].win_amount, 0.33); // 33 cents
      assert.strictEqual(wins[2].win_amount, 0.33); // 33 cents

      restoreDataDir();
    });
  });

  describe("getHand", function () {
    it("finds a captured hand only once its file is written", async function () {
      const { game, players } = createGameWithPlayers();
      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;
      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordBlind(game.id, players[0].id, "sb", 25);
      HandHistory.recordBlind(game.id, players[1].id, "bb", 50);

      const captured = HandHistory.captureHand(game, [
        {
          potAmount: 75,
          winners: [1],
          winningHand: null,
          winningCards: null,
          awards: [{ seat: 1, amount: 75 }],
        },
      ]);
      const beforeWrite = await HandHistory.getHand(game.id, 1);
      HandHistory.persistHand(game.id, captured);

      assert.strictEqual(beforeWrite, undefined);
      assert.strictEqual(
        (await HandHistory.getHand(game.id, 1))?.game_number,
        `${game.id}-1`,
      );
      restoreDataDir();
    });

    it("retrieves a recorded hand from its file", async function () {
      const { game, players } = createGameWithPlayers();

      testDataDir = await createTempDataDir();
      process.env.DATA_DIR = testDataDir;

      game.handNumber++;
      HandHistory.startHand(game);
      HandHistory.recordBlind(game.id, players[0].id, "sb", 25);
      HandHistory.recordBlind(game.id, players[1].id, "bb", 50);

      await HandHistory.finalizeHand(game, [
        {
          potAmount: 75,
          winners: [1],
          winningHand: null,
          winningCards: null,
          awards: [{ seat: 1, amount: 75 }],
        },
      ]);

      const hand = await HandHistory.getHand(game.id, 1);
      assert.ok(hand);
      assert.strictEqual(hand.game_number, `${game.id}-1`);

      restoreDataDir();
    });
  });
});
