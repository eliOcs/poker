import { describe, it, beforeEach } from "node:test";
import assert from "node:assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as TournamentTick from "../../../src/backend/poker/tournament-tick.js";
import * as Tournament from "../../../src/shared/tournament.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import { spectatorView } from "./test-helpers.js";

describe("tournament-tick", () => {
  let game;

  it("rejects invalid legacy tournament durations", () => {
    assert.throws(
      () => Game.createTournament({ durationMinutes: 0 }),
      /tournamentDurationMinutes must be a positive number/,
    );
    assert.throws(
      () => Game.createTournament({ durationMinutes: Number.NaN }),
      /tournamentDurationMinutes must be a positive number/,
    );
  });

  beforeEach(() => {
    game = Game.createTournament();
    // Add players
    game.seats[0] = Seat.occupied({ id: "player1" }, Tournament.INITIAL_STACK);
    game.seats[1] = Seat.occupied({ id: "player2" }, Tournament.INITIAL_STACK);
    // Simulate tournament started (first hand dealt)
    game.tournament.startTime = new Date().toISOString();
  });

  describe("tick", () => {
    it("counts the level clock down during waiting phase", () => {
      game.hand.phase = "waiting";
      const initialTimeLeft = spectatorView(game).tournament.timeToNextLevel;

      TournamentTick.tick(game);

      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        initialTimeLeft - 1,
      );
    });

    it("counts the level clock down during active hand (preflop)", () => {
      game.hand.phase = "preflop";
      const initialTimeLeft = spectatorView(game).tournament.timeToNextLevel;

      TournamentTick.tick(game);

      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        initialTimeLeft - 1,
        "level clock should run during preflop",
      );
    });

    it("counts the level clock down during active hand (flop)", () => {
      game.hand.phase = "flop";
      const initialTimeLeft = spectatorView(game).tournament.timeToNextLevel;

      TournamentTick.tick(game);

      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        initialTimeLeft - 1,
        "level clock should run during flop",
      );
    });

    it("counts the level clock down during active hand (turn)", () => {
      game.hand.phase = "turn";
      const initialTimeLeft = spectatorView(game).tournament.timeToNextLevel;

      TournamentTick.tick(game);

      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        initialTimeLeft - 1,
        "level clock should run during turn",
      );
    });

    it("counts the level clock down during active hand (river)", () => {
      game.hand.phase = "river";
      const initialTimeLeft = spectatorView(game).tournament.timeToNextLevel;

      TournamentTick.tick(game);

      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        initialTimeLeft - 1,
        "level clock should run during river",
      );
    });

    it("counts the level clock down during showdown", () => {
      game.hand.phase = "showdown";
      const initialTimeLeft = spectatorView(game).tournament.timeToNextLevel;

      TournamentTick.tick(game);

      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        initialTimeLeft - 1,
        "level clock should run during showdown",
      );
    });

    it("should trigger a level change after the Sit & Go level duration", () => {
      game.tournament.levelTicks = game.tournament.levelDurationTicks - 1;
      game.hand.phase = "preflop";

      const result = TournamentTick.tick(game);

      assert.equal(result.levelChanged, true);
      assert.equal(result.completedLevel, 1);
      assert.equal(spectatorView(game).tournament.level, 2);
      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        spectatorView(game).tournament.levelDurationTicks,
      );
    });

    it("should trigger a break after every four levels", () => {
      assert.deepEqual(
        spectatorView(game).tournament.breakAfterLevels.slice(0, 2),
        [4, 8],
      );

      for (const level of game.tournament.breakAfterLevels.slice(0, 2)) {
        game.tournament.level = level;
        game.tournament.levelTicks = game.tournament.levelDurationTicks - 1;
        game.tournament.onBreak = false;
        game.hand.phase = "waiting";

        const result = TournamentTick.tick(game);

        assert.equal(result.breakStarted, true);
        assert.equal(result.completedLevel, level);
        assert.equal(spectatorView(game).tournament.onBreak, true);
        assert.equal(spectatorView(game).tournament.pendingBreak, false);
      }
    });

    it("should set pendingBreak when level 4 ends during active hand", () => {
      game.tournament.level = game.tournament.breakAfterLevels[0];
      game.tournament.levelTicks = game.tournament.levelDurationTicks - 1;
      game.hand.phase = "flop"; // Hand in progress

      const result = TournamentTick.tick(game);

      assert.equal(result.breakStarted, false, "break should not start yet");
      assert.equal(
        result.completedLevel,
        spectatorView(game).tournament.breakAfterLevels[0],
      );
      assert.equal(
        spectatorView(game).tournament.onBreak,
        false,
        "should not be on break",
      );
      assert.equal(
        spectatorView(game).tournament.pendingBreak,
        true,
        "break should be pending",
      );
    });

    it("should advance after a break without completing another playing level", () => {
      game.tournament.level = game.tournament.breakAfterLevels[0];
      game.tournament.onBreak = true;
      game.tournament.breakTicks = game.tournament.breakDurationTicks - 1;

      const result = TournamentTick.tick(game);

      assert.equal(result.breakEnded, true);
      assert.equal(result.completedLevel, undefined);
      assert.equal(
        spectatorView(game).tournament.level,
        spectatorView(game).tournament.breakAfterLevels[0] + 1,
      );
    });

    it("should report completion of the maximum playing level", () => {
      const maxLevel = game.tournament.blindLevels.length;
      game.tournament.level = maxLevel;
      game.tournament.levelTicks = game.tournament.levelDurationTicks - 1;

      const result = TournamentTick.tick(game);

      assert.equal(result.completedLevel, maxLevel);
      assert.equal(spectatorView(game).tournament.level, maxLevel);
      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        spectatorView(game).tournament.levelDurationTicks,
      );
    });

    it("rejects a current level missing from a custom schedule", () => {
      game.tournament.blindLevels = game.tournament.blindLevels.slice(0, 1);
      game.tournament.level = 2;
      game.tournament.levelTicks = game.tournament.levelDurationTicks - 1;

      assert.throws(
        () => TournamentTick.tick(game),
        /blind schedule has no level 2/,
      );
    });

    it("holds the level clock before the tournament starts", () => {
      game.tournament.startTime = null;
      const initialTimeLeft = spectatorView(game).tournament.timeToNextLevel;

      TournamentTick.tick(game);

      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        initialTimeLeft,
        "level clock should not run before first hand starts",
      );
    });
  });

  describe("shouldTournamentTick", () => {
    it("should return true during waiting phase", () => {
      game.hand.phase = "waiting";
      assert.equal(TournamentTick.shouldTournamentTick(game), true);
    });

    it("should return true during active hand", () => {
      game.hand.phase = "preflop";
      assert.equal(
        TournamentTick.shouldTournamentTick(game),
        true,
        "tournament should tick during active hands",
      );
    });

    it("should return true during break", () => {
      game.tournament.onBreak = true;
      assert.equal(TournamentTick.shouldTournamentTick(game), true);
    });

    it("should return false for non-tournament games", () => {
      const cashGame = Game.create({ seats: 6 });
      assert.equal(TournamentTick.shouldTournamentTick(cashGame), false);
    });

    it("should return false before tournament starts (no startTime)", () => {
      game.tournament.startTime = null;
      assert.equal(
        TournamentTick.shouldTournamentTick(game),
        false,
        "tournament should not tick before first hand starts",
      );
    });
  });

  describe("getTimeToNextLevel", () => {
    it("should return remaining ticks until level change", () => {
      game.tournament.levelTicks = 100;
      const expected = game.tournament.levelDurationTicks - 100;

      assert.equal(TournamentTick.getTimeToNextLevel(game), expected);
    });

    it("should return remaining break ticks when on break", () => {
      game.tournament.onBreak = true;
      game.tournament.breakTicks = 50;
      const expected = Tournament.BREAK_DURATION_TICKS - 50;

      assert.equal(TournamentTick.getTimeToNextLevel(game), expected);
    });

    it("should return null for non-tournament games", () => {
      const cashGame = Game.create({ seats: 6 });
      assert.equal(TournamentTick.getTimeToNextLevel(cashGame), null);
    });
  });

  describe("startPendingBreak", () => {
    it("should start break when pendingBreak is true", () => {
      game.tournament.pendingBreak = true;

      const result = TournamentTick.startPendingBreak(game);

      assert.equal(result.breakStarted, true);
      assert.equal(spectatorView(game).tournament.onBreak, true);
      assert.equal(spectatorView(game).tournament.pendingBreak, false);
      assert.equal(
        spectatorView(game).tournament.timeToNextLevel,
        spectatorView(game).tournament.breakDurationTicks,
      );
    });

    it("should not start break when pendingBreak is false", () => {
      game.tournament.pendingBreak = false;

      const result = TournamentTick.startPendingBreak(game);

      assert.equal(result.breakStarted, false);
      assert.equal(spectatorView(game).tournament.onBreak, false);
    });

    it("should return empty result for non-tournament games", () => {
      const cashGame = Game.create({ seats: 6 });

      const result = TournamentTick.startPendingBreak(cashGame);

      assert.equal(result.breakStarted, false);
    });
  });

  describe("winner reporting", () => {
    it("should report tournamentEnded when winner is already set", () => {
      game.tournament.winner = 0;

      const result = TournamentTick.tick(game);

      assert.equal(result.tournamentEnded, true);
    });

    it("should not report tournamentEnded when no winner yet", () => {
      const result = TournamentTick.tick(game);

      assert.equal(result.tournamentEnded, false);
      assert.equal(spectatorView(game).tournament.winner, null);
    });

    it("should not set winner (that is done by autoStartNextHand)", () => {
      // Even with only one player having chips, tick does not set winner
      game.seats[1].stack = 0;

      const result = TournamentTick.tick(game);

      assert.equal(
        spectatorView(game).tournament.winner,
        null,
        "tick should not detect winner - autoStartNextHand does that",
      );
      assert.equal(result.tournamentEnded, false);
    });
  });
});

describe("Sit & Go blind schedule", () => {
  it("uses speed and table size to generate the schedule", () => {
    const turbo = Game.createTournament({ seats: 6, speed: "turbo" });
    const normal = Game.createTournament({ seats: 6, speed: "normal" });
    const headsUp = Game.createTournament({ seats: 2, speed: "semi-turbo" });
    const fullRing = Game.createTournament({ seats: 9, speed: "semi-turbo" });

    assert.equal(turbo.tournament.speed, "turbo");
    assert.equal(turbo.tournament.levelDurationTicks, 10 * 60);
    assert.ok(
      normal.tournament.durationMinutes > turbo.tournament.durationMinutes,
      "slower tournaments should take longer",
    );
    assert.ok(
      fullRing.tournament.blindLevels.at(-4).big >
        headsUp.tournament.blindLevels.at(-4).big,
      "larger tables should target a larger finishing big blind",
    );
  });
});
