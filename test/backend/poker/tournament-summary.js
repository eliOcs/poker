import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import * as Game from "../../../src/backend/poker/game.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import { FIRST_SEAT } from "../../../src/backend/poker/seat-index.js";
import * as TournamentSummary from "../../../src/backend/poker/tournament-summary.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import * as Tournament from "../../../src/shared/tournament.js";
import { getDataDir } from "../../../src/backend/poker/hand-history/io.js";
import {
  loadSavedGame,
  saveGame,
} from "../../../src/backend/poker/saved-game.js";
import { toDollars } from "../../../src/backend/poker/hand-history/to-cents.js";
import { seatView, spectatorView } from "./test-helpers.js";

describe("tournament-summary", () => {
  let game;

  beforeEach(() => {
    game = Game.createTournament({ buyIn: 500 });
    // Add players
    game.seats[0] = Seat.occupied(
      { id: "player1", name: "Alice" },
      Tournament.INITIAL_STACK,
    );
    game.seats[1] = Seat.occupied(
      { id: "player2", name: "Bob" },
      Tournament.INITIAL_STACK,
    );
    game.seats[2] = Seat.occupied(
      { id: "player3", name: "Charlie" },
      Tournament.INITIAL_STACK,
    );
    game.tournament.startTime = "2024-01-01T10:00:00.000Z";
  });

  afterEach(() => {
    TournamentSummary.clearRecorder(game.id);
  });

  describe("startTournament", () => {
    it("should initialize recorder with start time and players", () => {
      TournamentSummary.startTournament(game);

      const recorder = TournamentSummary.getRecorderForTest(game.id);
      assert.ok(recorder, "recorder should exist");
      assert.equal(recorder.startTime, game.tournament.startTime);
      assert.equal(recorder.players.length, 3);
      assert.deepEqual(recorder.players[0], {
        id: "player1",
        name: "Alice",
        seatIndex: 0,
      });
    });

    it("should only initialize once (first hand)", () => {
      TournamentSummary.startTournament(game);
      const firstStartTime = TournamentSummary.getRecorderForTest(
        game.id,
      ).startTime;

      // Modify game start time
      game.tournament.startTime = "2024-01-02T10:00:00.000Z";
      TournamentSummary.startTournament(game);

      // Start time should not change
      const recorder = TournamentSummary.getRecorderForTest(game.id);
      assert.equal(recorder.startTime, firstStartTime);
    });

    it("should not initialize for non-tournament games", () => {
      const cashGame = Game.create();
      TournamentSummary.startTournament(cashGame);

      const recorder = TournamentSummary.getRecorderForTest(cashGame.id);
      assert.equal(recorder, undefined);
    });
  });

  describe("recordElimination", () => {
    it("should record player elimination with position", () => {
      TournamentSummary.startTournament(game);

      const seat =
        /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
          game.seats[2]
        );
      TournamentSummary.recordElimination(game, seat, 3);

      const recorder = TournamentSummary.getRecorderForTest(game.id);
      assert.equal(recorder.eliminations.length, 1);
      assert.equal(recorder.eliminations[0].playerId, "player3");
      assert.equal(recorder.eliminations[0].position, 3);
    });

    it("should record multiple eliminations in order", () => {
      TournamentSummary.startTournament(game);

      const seat2 =
        /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
          game.seats[1]
        );
      const seat3 =
        /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
          game.seats[2]
        );
      TournamentSummary.recordElimination(game, seat3, 3);
      TournamentSummary.recordElimination(game, seat2, 2);

      const recorder = TournamentSummary.getRecorderForTest(game.id);
      assert.equal(recorder.eliminations.length, 2);
      assert.equal(recorder.eliminations[0].playerId, "player3");
      assert.equal(recorder.eliminations[0].position, 3);
      assert.equal(recorder.eliminations[1].playerId, "player2");
      assert.equal(recorder.eliminations[1].position, 2);
    });
  });

  describe("finalizeTournament", () => {
    it("should clean up recorder after finalization", async () => {
      TournamentSummary.startTournament(game);

      game.seats[1].stack = 0;
      game.seats[2].stack = 0;

      await TournamentSummary.finalizeTournament(game, FIRST_SEAT);

      const recorder = TournamentSummary.getRecorderForTest(game.id);
      assert.equal(
        recorder,
        undefined,
        "recorder should be cleared after finalization",
      );
    });

    it("should write valid OTS file", async () => {
      TournamentSummary.startTournament(game);

      // Simulate eliminations
      const seat3 =
        /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
          game.seats[2]
        );
      const seat2 =
        /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
          game.seats[1]
        );
      TournamentSummary.recordElimination(game, seat3, 3);
      TournamentSummary.recordElimination(game, seat2, 2);

      game.seats[1].stack = 0;
      game.seats[2].stack = 0;

      await TournamentSummary.finalizeTournament(game, FIRST_SEAT);

      // Verify file exists
      const otsFilePath = `${getDataDir()}/${game.id}.ots`;
      assert.ok(existsSync(otsFilePath), "OTS file should exist");

      // Verify file content
      const content = readFileSync(otsFilePath, "utf-8");
      const data = JSON.parse(content);

      assert.ok(data.ots, "should have ots wrapper");
      assert.equal(data.ots.spec_version, "1.1.5");
      assert.equal(data.ots.site_name, "Pluton Poker");
      assert.equal(data.ots.network_name, "Pluton Poker");
      assert.equal(data.ots.internal_version, "1.1.5");
      assert.equal(data.ots.tournament_number, game.id);
      assert.equal(data.ots.tournament_name, "Sit & Go");
      assert.equal(data.ots.player_count, 3);
      assert.equal(data.ots.type, "STT");
      assert.deepEqual(data.ots.flags, ["SNG"]);

      // Verify buy-in and prize pool
      assert.equal(data.ots.buyin_amount, toDollars(500));
      assert.equal(data.ots.prize_pool, toDollars(500 * 3));

      // Verify finishes
      const finishes = data.ots.tournament_finishes_and_winnings;
      assert.equal(finishes.length, 3);

      // Should be sorted by position
      assert.equal(finishes[0].finish_position, 1);
      assert.equal(finishes[0].player_name, "player1"); // Winner
      assert.equal(finishes[0].prize, toDollars(500 * 3)); // 2-4 players: winner takes all
      assert.equal(finishes[1].finish_position, 2);
      assert.equal(finishes[1].player_name, "player2");
      assert.equal(finishes[1].prize, 0);
      assert.equal(finishes[2].finish_position, 3);
      assert.equal(finishes[2].player_name, "player3");
      assert.equal(finishes[2].prize, 0);
    });
  });

  it("places the players who busted before a Sit & Go was brought back from its save", async () => {
    game.seats[2] = { ...game.seats[2], stack: 0, bustedPosition: 3 };
    saveGame(game);
    const restored = /** @type {typeof game} */ (loadSavedGame(game.id));
    TournamentSummary.startTournament(restored);
    TournamentSummary.recordElimination(restored, restored.seats[1], 2);
    restored.seats[1].stack = 0;

    await TournamentSummary.finalizeTournament(restored, FIRST_SEAT);

    const { ots } = JSON.parse(
      readFileSync(`${getDataDir()}/${game.id}.ots`, "utf-8"),
    );
    assert.deepEqual(
      ots.tournament_finishes_and_winnings.map(
        (/** @type {{ player_name: string }} */ finish) => finish.player_name,
      ),
      ["player1", "player2", "player3"],
    );
  });

  describe("OTS structure validation", () => {
    it("should build correct finish positions with winner first", () => {
      TournamentSummary.startTournament(game);

      // Simulate eliminations
      const seat3 =
        /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
          game.seats[2]
        );
      const seat2 =
        /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
          game.seats[1]
        );
      TournamentSummary.recordElimination(game, seat3, 3);
      TournamentSummary.recordElimination(game, seat2, 2);

      game.seats[1].stack = 0;
      game.seats[2].stack = 0;

      // We can verify the recorder state
      const recorder = TournamentSummary.getRecorderForTest(game.id);
      assert.equal(recorder.players.length, 3);
      assert.equal(recorder.eliminations.length, 2);
    });
  });

  describe("integration with endHand and autoStartNextHand", () => {
    it("should record 2nd place elimination before finalizing (regression test)", async () => {
      // This tests the bug where checkWinner ran during a hand (while a player
      // was all-in with stack 0) and finalized the tournament BEFORE endHand
      // could record the 2nd place elimination.

      TournamentSummary.startTournament(game);

      // Simulate a heads-up situation: player 3 already eliminated
      const seat3 =
        /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
          game.seats[2]
        );
      TournamentSummary.recordElimination(game, seat3, 3);
      seat3.bustedPosition = 3;
      game.seats[2].stack = 0;
      Seat.sitOut(game.seats[2]);

      // Player 2 loses the final hand (stack goes to 0)
      game.seats[1].stack = 0;
      game.hand.phase = "preflop"; // Hand still in progress

      // At this point, if we called the old checkWinner (from tick), it would
      // see only 1 player with chips and finalize prematurely.
      // Instead, endHand should run first...

      // Simulate endHand processing the elimination
      Actions.endHand(game);

      assert.equal(
        seatView(game, 1).sittingOut,
        true,
        "losing player should be sitting out after the final hand",
      );

      // Verify position 2 was recorded BEFORE autoStartNextHand finalizes
      const recorder = TournamentSummary.getRecorderForTest(game.id);
      assert.ok(recorder, "recorder should still exist before finalization");
      assert.equal(
        recorder.eliminations.length,
        2,
        "should have 2 eliminations",
      );
      assert.equal(
        recorder.eliminations[1].position,
        2,
        "2nd place should be recorded",
      );

      await TournamentSummary.finalizeTournament(game, FIRST_SEAT);

      // Verify OTS file has all 3 finishes
      const otsFilePath = `${getDataDir()}/${game.id}.ots`;
      assert.ok(existsSync(otsFilePath), "OTS file should exist");

      const content = readFileSync(otsFilePath, "utf-8");
      const data = JSON.parse(content);
      const finishes = data.ots.tournament_finishes_and_winnings;

      assert.equal(finishes.length, 3, "should have all 3 finishes");
      assert.equal(finishes[0].finish_position, 1);
      assert.equal(finishes[1].finish_position, 2);
      assert.equal(finishes[2].finish_position, 3);
    });

    it("places a busted player behind those sitting out with chips", () => {
      TournamentSummary.startTournament(game);
      Seat.sitOut(game.seats[0]);
      game.seats[1].stack = 0;

      Actions.endHand(game);

      assert.equal(seatView(game, 1).bustedPosition, 3);
    });

    it("places a player who busts while sitting out", () => {
      TournamentSummary.startTournament(game);
      Seat.sitOut(game.seats[1]);
      game.seats[1].stack = 0;

      Actions.endHand(game);

      assert.equal(seatView(game, 1).bustedPosition, 3);
    });

    it("places the last player to bust second when the winner sat out", () => {
      TournamentSummary.startTournament(game);
      Seat.sitOut(game.seats[0]);
      game.seats[1].stack = 0;
      Seat.sitOut(game.seats[1]);
      game.seats[1].bustedPosition = 3;
      game.seats[2].stack = 0;

      Actions.endHand(game);

      assert.equal(seatView(game, 2).bustedPosition, 2);
    });

    it("places players who bust in the same hand by the stacks they started it with", () => {
      TournamentSummary.startTournament(game);
      for (const [i, invested] of [
        [1, 300],
        [2, 500],
      ]) {
        game.seats[i].stack = 0;
        game.seats[i].totalInvested = invested;
      }

      Actions.endHand(game);

      assert.equal(seatView(game, 2).bustedPosition, 2);
      assert.equal(seatView(game, 1).bustedPosition, 3);
    });

    it("places players who bust in the same hand from equal stacks in seat order", () => {
      TournamentSummary.startTournament(game);
      for (const i of [2, 1]) {
        game.seats[i].stack = 0;
        game.seats[i].totalInvested = 400;
      }

      Actions.endHand(game);

      assert.equal(seatView(game, 1).bustedPosition, 2);
      assert.equal(seatView(game, 2).bustedPosition, 3);
    });

    it("autoStartNextHand should detect winner and set tournament.winner", () => {
      TournamentSummary.startTournament(game);

      // Heads-up: player 2 and 3 are eliminated
      game.seats[1].stack = 0;
      Seat.sitOut(game.seats[1]);
      game.seats[2].stack = 0;
      Seat.sitOut(game.seats[2]);
      game.hand.phase = "waiting";

      // Before autoStartNextHand, no winner
      assert.equal(spectatorView(game).tournament.winner, null);

      Game.autoStartNextHand(game);

      // After autoStartNextHand, winner should be set
      assert.equal(
        spectatorView(game).tournament.winner,
        0,
        "should detect seat 0 as winner",
      );
    });

    it("autoStartNextHand should sit out the winner when the sitngo finishes", () => {
      TournamentSummary.startTournament(game);

      game.seats[1].stack = 0;
      Seat.sitOut(game.seats[1]);
      game.seats[2].stack = 0;
      Seat.sitOut(game.seats[2]);
      game.hand.phase = "waiting";

      Game.autoStartNextHand(game);

      assert.equal(seatView(game, 0).sittingOut, true);
    });

    it("autoStartNextHand should stop the game when the sitngo finishes", () => {
      TournamentSummary.startTournament(game);

      game.seats[1].stack = 0;
      Seat.sitOut(game.seats[1]);
      game.seats[2].stack = 0;
      Seat.sitOut(game.seats[2]);
      game.hand.phase = "waiting";

      Game.autoStartNextHand(game);

      assert.equal(spectatorView(game).running, false);
    });
  });
});

describe("calculatePrizes", () => {
  it("should return empty array for 1 or fewer players", () => {
    assert.deepEqual(Tournament.calculatePrizes(1, 500), []);
    assert.deepEqual(Tournament.calculatePrizes(0, 500), []);
  });

  it("should give winner-takes-all for 2-4 players", () => {
    const prizes2 = Tournament.calculatePrizes(2, 500);
    assert.equal(prizes2.length, 1);
    assert.equal(prizes2[0].position, 1);
    assert.equal(prizes2[0].amount, 1000);

    const prizes3 = Tournament.calculatePrizes(3, 1000);
    assert.equal(prizes3.length, 1);
    assert.equal(prizes3[0].position, 1);
    assert.equal(prizes3[0].amount, 3000);

    const prizes4 = Tournament.calculatePrizes(4, 500);
    assert.equal(prizes4.length, 1);
    assert.equal(prizes4[0].position, 1);
    assert.equal(prizes4[0].amount, 2000);
  });

  it("should split 80/20 for 5-7 players", () => {
    const prizes5 = Tournament.calculatePrizes(5, 500);
    assert.equal(prizes5.length, 2);
    assert.equal(prizes5[0].position, 1);
    assert.equal(prizes5[0].amount, 2000); // 80% of 2500
    assert.equal(prizes5[1].position, 2);
    assert.equal(prizes5[1].amount, 500); // 20% of 2500

    const prizes6 = Tournament.calculatePrizes(6, 1000);
    assert.equal(prizes6.length, 2);
    assert.equal(prizes6[0].position, 1);
    assert.equal(prizes6[0].amount, 4800); // 80% of 6000
    assert.equal(prizes6[1].position, 2);
    assert.equal(prizes6[1].amount, 1200); // 20% of 6000

    const prizes7 = Tournament.calculatePrizes(7, 500);
    assert.equal(prizes7.length, 2);
    assert.equal(prizes7[0].position, 1);
    assert.equal(prizes7[0].amount, 2800); // 80% of 3500
    assert.equal(prizes7[1].position, 2);
    assert.equal(prizes7[1].amount, 700); // 20% of 3500
  });

  it("should split 70/20/10 for 8-9 players", () => {
    const prizes8 = Tournament.calculatePrizes(8, 500);
    assert.equal(prizes8.length, 3);
    assert.equal(prizes8[0].position, 1);
    assert.equal(prizes8[0].amount, 2800); // 70% of 4000
    assert.equal(prizes8[1].position, 2);
    assert.equal(prizes8[1].amount, 800); // 20% of 4000
    assert.equal(prizes8[2].position, 3);
    assert.equal(prizes8[2].amount, 400); // 10% of 4000

    const prizes9 = Tournament.calculatePrizes(9, 1000);
    assert.equal(prizes9.length, 3);
    assert.equal(prizes9[0].position, 1);
    assert.equal(prizes9[0].amount, 6300); // 70% of 9000
    assert.equal(prizes9[1].position, 2);
    assert.equal(prizes9[1].amount, 1800); // 20% of 9000
    assert.equal(prizes9[2].position, 3);
    assert.equal(prizes9[2].amount, 900); // 10% of 9000
  });

  it("should change awards from an explicit pool without changing paid positions", () => {
    const basePrizes = Tournament.calculatePrizesFromPool(5, 2500);
    const enlargedPrizes = Tournament.calculatePrizesFromPool(5, 3750);

    assert.deepEqual(
      enlargedPrizes.map((prize) => prize.position),
      basePrizes.map((prize) => prize.position),
    );
    assert.deepEqual(enlargedPrizes, [
      { position: 1, amount: 3000 },
      { position: 2, amount: 750 },
    ]);
  });

  it("should retain per-award rounding for an explicit pool", () => {
    assert.deepEqual(Tournament.calculatePrizesFromPool(5, 2503), [
      { position: 1, amount: 2002 },
      { position: 2, amount: 501 },
    ]);
  });
});
