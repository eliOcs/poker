import { describe, it, beforeEach } from "node:test";
import assert from "node:assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as Betting from "../../../src/backend/poker/betting.js";
import * as ActionClock from "../../../src/backend/poker/action-clock.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import {
  tick,
  shouldTickBeRunning,
} from "../../../src/backend/poker/game-tick.js";
import { createHeadsUpGame, seatView, spectatorView } from "./test-helpers.js";

const { RUNOUT_DELAY_TICKS } = Game;

describe("game-tick", () => {
  /** @type {import('../../../src/backend/poker/game.js').Game} */
  let game;

  beforeEach(() => {
    game = createHeadsUpGame();
  });

  describe("tick", () => {
    describe("countdown", () => {
      it("should decrement countdown", () => {
        game.countdown = 3;
        const result = tick(game);

        assert.strictEqual(spectatorView(game).countdown, 2);
        assert.strictEqual(result.shouldBroadcast, true);
        assert.strictEqual(result.startHand, false);
      });

      it("should trigger startHand when countdown reaches 0", () => {
        game.countdown = 1;
        const result = tick(game);

        assert.strictEqual(spectatorView(game).countdown, undefined);
        assert.strictEqual(result.startHand, true);
        assert.strictEqual(result.shouldBroadcast, true);
      });

      it("takes the finished hand off the table for the countdown's last second", () => {
        Game.startHand(game);
        Actions.fold(game, { seat: spectatorView(game).hand.actingSeat });
        Game.processGameFlow(game);
        const stacks = spectatorView(game).seats.map(
          (seat) => !seat.empty && seat.stack,
        );

        for (let second = 1; second <= 3; second++) {
          assert.notStrictEqual(tick(game).clearTable, true);
          assert.ok(
            spectatorView(game).winnerMessage,
            "the result shows while counting down",
          );
          assert.ok(
            spectatorView(game).seats.some(
              (seat) => !seat.empty && seat.folded,
            ),
          );
        }

        assert.strictEqual(tick(game).clearTable, true);
        Game.clearTable(game);
        assert.deepStrictEqual(spectatorView(game).board.cards, []);
        assert.strictEqual(spectatorView(game).winnerMessage, undefined);
        spectatorView(game).seats.forEach((seat, seatIndex) => {
          if (seat.empty) return;
          const view = seatView(game, seatIndex);
          assert.deepStrictEqual(view.cards, []);
          assert.strictEqual(view.folded, false);
          assert.strictEqual(view.handResult, undefined);
        });
        assert.deepStrictEqual(
          spectatorView(game).seats.map((seat) => !seat.empty && seat.stack),
          stacks,
        );

        const result = tick(game);
        assert.strictEqual(result.startHand, true);
      });

      it("should not trigger startHand when countdown is above 0", () => {
        game.countdown = 2;
        const result = tick(game);

        assert.strictEqual(spectatorView(game).countdown, 1);
        assert.strictEqual(result.startHand, false);
      });
    });

    describe("tournament clock", () => {
      /** @type {import('../../../src/backend/poker/game.js').Game} */
      let sitAndGo;

      beforeEach(() => {
        sitAndGo = Game.createTournament();
        Actions.sit(sitAndGo, { seat: 0, player: { id: "player1" } });
        Actions.sit(sitAndGo, { seat: 1, player: { id: "player2" } });
        sitAndGo.tournament.startTime = new Date().toISOString();
      });

      it("broadcasts when the blind level goes up", () => {
        sitAndGo.tournament.levelTicks =
          sitAndGo.tournament.levelDurationTicks - 1;

        const result = tick(sitAndGo);

        assert.strictEqual(spectatorView(sitAndGo).tournament.level, 2);
        assert.strictEqual(result.shouldBroadcast, true);
      });

      it("holds the countdown to the next hand during a break", () => {
        sitAndGo.tournament.breakPhase = { kind: "on", elapsedTicks: 0 };
        sitAndGo.countdown = 3;

        const result = tick(sitAndGo);

        assert.strictEqual(spectatorView(sitAndGo).countdown, 3);
        assert.strictEqual(result.shouldBroadcast, true);
      });
    });

    describe("action wait ticks", () => {
      beforeEach(() => {
        Betting.startBettingRound(game, "flop");
      });

      it("should increment wait ticks while a player is acting", () => {
        assert.strictEqual(spectatorView(game).hand.actingTicks, 0);

        tick(game);
        assert.strictEqual(spectatorView(game).hand.actingTicks, 1);

        tick(game);
        assert.strictEqual(spectatorView(game).hand.actingTicks, 2);
      });

      it("should not increment wait ticks when no one is acting", () => {
        delete game.hand.turn;
        game.actionClock.waitTicks = 0;

        tick(game);
        assert.strictEqual(spectatorView(game).hand.actingTicks, 0);
      });
    });

    describe("clock expiry", () => {
      beforeEach(() => {
        Betting.startBettingRound(game, "flop");
      });

      it("should trigger auto-action when clock expires", () => {
        const actingSeat = spectatorView(game).hand.actingSeat;
        game.actionClock.countdownTicks = ActionClock.CLOCK_DURATION_TICKS - 1;

        const result = tick(game);

        assert.strictEqual(result.autoActionSeat, actingSeat);
        assert.strictEqual(result.autoActionReason, "clock");
      });

      it("should not trigger auto-action if clock not expired", () => {
        game.actionClock.countdownTicks = ActionClock.CLOCK_DURATION_TICKS - 2;

        const result = tick(game);

        assert.strictEqual(result.autoActionSeat, undefined);
      });

      it("should not trigger auto-action if clock not called", () => {
        game.actionClock.countdownTicks = 0;

        const result = tick(game);

        assert.strictEqual(result.autoActionSeat, undefined);
      });

      it("should count a called clock down each tick", () => {
        game.actionClock.countdownTicks = 1;
        const remaining = ActionClock.CLOCK_DURATION_TICKS - 1;

        tick(game);
        assert.strictEqual(
          spectatorView(game).hand.clockRemaining,
          remaining - 1,
        );

        tick(game);
        assert.strictEqual(
          spectatorView(game).hand.clockRemaining,
          remaining - 2,
        );
      });

      it("should request exactly one automatic action when clock expires", () => {
        const actingSeat = spectatorView(game).hand.actingSeat;
        game.actionClock.countdownTicks = ActionClock.CLOCK_DURATION_TICKS - 1;

        const expiryTick = tick(game);
        const laterTick = tick(game);

        assert.strictEqual(expiryTick.autoActionSeat, actingSeat);
        assert.strictEqual(expiryTick.autoActionReason, "clock");
        assert.strictEqual(laterTick.autoActionSeat, undefined);
      });
    });

    describe("shouldTickBeRunning", () => {
      it("should return false when no countdown and no one acting", () => {
        game.countdown = null;
        delete game.hand.turn;

        assert.strictEqual(shouldTickBeRunning(game), false);
      });

      it("should return true when countdown is active", () => {
        game.countdown = 2;
        delete game.hand.turn;

        assert.strictEqual(shouldTickBeRunning(game), true);
      });

      it("should return true when someone is acting", () => {
        game.countdown = null;
        Betting.startBettingRound(game, "flop");

        assert.strictEqual(shouldTickBeRunning(game), true);
      });
    });

    describe("shouldBroadcast", () => {
      it("should broadcast when countdown is active", () => {
        game.countdown = 2;

        const result = tick(game);

        assert.strictEqual(result.shouldBroadcast, true);
      });

      it("should broadcast when someone is acting", () => {
        Betting.startBettingRound(game, "flop");

        const result = tick(game);

        assert.strictEqual(result.shouldBroadcast, true);
      });

      it("should not broadcast when idle", () => {
        game.countdown = null;
        delete game.hand.turn;

        const result = tick(game);

        assert.strictEqual(result.shouldBroadcast, false);
      });
    });

    describe("post-fold muck countdown", () => {
      it("auto-mucks after exactly five ticks", () => {
        delete game.hand.turn;
        game.seats[0].disclosure = { kind: "deciding", remainingTicks: 5 };

        for (let tickNumber = 1; tickNumber < 5; tickNumber += 1) {
          const result = tick(game);
          assert.strictEqual(result.autoMuckSeats, undefined);
        }

        const result = tick(game);

        assert.deepStrictEqual(result.autoMuckSeats, [0]);
        assert.strictEqual(tick(game).autoMuckSeats, undefined);
        assert.strictEqual(result.shouldBroadcast, true);
      });

      it("keeps the timer running when muck is the only pending work", () => {
        game.countdown = null;
        delete game.hand.turn;
        game.seats[0].disclosure = { kind: "deciding", remainingTicks: 5 };

        assert.strictEqual(shouldTickBeRunning(game), true);
      });
    });
  });

  describe("shouldTickBeRunning", () => {
    it("should return true when countdown is active", () => {
      game.countdown = 3;
      assert.strictEqual(shouldTickBeRunning(game), true);
    });

    it("should return true when someone is acting", () => {
      Betting.startBettingRound(game, "flop");
      assert.strictEqual(shouldTickBeRunning(game), true);
    });

    it("should return false when idle", () => {
      game.countdown = null;
      delete game.hand.turn;
      assert.strictEqual(shouldTickBeRunning(game), false);
    });
  });

  describe("game state initialization", () => {
    it("should initialize action clock state", () => {
      const newGame = Game.create();
      assert.deepStrictEqual(newGame.actionClock, {
        waitTicks: 0,
        countdownTicks: 0,
      });
    });
  });

  describe("runout tick", () => {
    it("deals the next street after the runout delay", () => {
      game.runout = { active: true, delayTicks: RUNOUT_DELAY_TICKS };
      delete game.hand.turn;

      for (let tickNumber = 1; tickNumber < RUNOUT_DELAY_TICKS; tickNumber++) {
        assert.strictEqual(tick(game).dealNextStreet, false);
      }

      assert.strictEqual(tick(game).dealNextStreet, true);
    });

    it("should trigger dealNextStreet when delay reaches 0", () => {
      game.runout = { active: true, delayTicks: 1 };
      delete game.hand.turn;

      const result = tick(game);

      assert.strictEqual(result.dealNextStreet, true);
      assert.strictEqual(result.shouldBroadcast, true);
    });

    it("should not trigger dealNextStreet when delay is above 0", () => {
      game.runout = { active: true, delayTicks: 2 };
      delete game.hand.turn;

      const result = tick(game);

      assert.strictEqual(result.dealNextStreet, false);
      assert.strictEqual(tick(game).dealNextStreet, true);
    });

    it("should not process runout when not active", () => {
      game.runout = null;
      delete game.hand.turn;

      const result = tick(game);

      assert.strictEqual(result.dealNextStreet, false);
    });

    it("shouldTickBeRunning returns true when runout is active", () => {
      game.runout = { active: true, delayTicks: 2 };
      game.countdown = null;
      delete game.hand.turn;

      assert.strictEqual(shouldTickBeRunning(game), true);
    });

    it("shouldTickBeRunning returns false when runout is inactive", () => {
      game.runout = { active: false, delayTicks: 2 };
      game.countdown = null;
      delete game.hand.turn;

      assert.strictEqual(shouldTickBeRunning(game), false);
    });
  });

  describe("RUNOUT_DELAY_TICKS constant", () => {
    it("should have correct default value", () => {
      assert.strictEqual(RUNOUT_DELAY_TICKS, 2);
    });
  });
});
