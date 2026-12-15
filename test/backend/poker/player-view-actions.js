import * as Seat from "../../../src/backend/poker/seat.js";
import { describe, it } from "node:test";
import * as assert from "assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as User from "../../../src/backend/user.js";
import * as Player from "../../../src/backend/poker/player.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import playerView from "../../../src/backend/poker/player-view.js";
import {
  faceUpCards,
  setupPreflop,
  sitAndBuyInPlayers,
} from "./test-helpers.js";

function createPlayer() {
  return Player.fromUser(User.create());
}

describe("Player View", function () {
  it("offers the acting player table talk alongside their decision", function () {
    const g = Game.create({ seats: 2 });
    const p1 = createPlayer();
    Actions.sit(g, { seat: 0, player: p1 });
    Actions.sit(g, { seat: 1, player: createPlayer() });
    g.hand = {
      phase: "flop",
      collectedPot: 10,
      currentBet: 0,
      turn: { seat: 0, open: true },
      lastRaiseSize: 0,
    };

    const actions = playerView(g, p1).seats[0].actions.map((a) => a.action);

    assert.ok(actions.includes("check") && actions.includes("chat"));
    assert.ok(actions.includes("emote"));
  });

  describe("callClock action", function () {
    it("should appear on waiting player's seat when opponent is acting too long", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });
      Actions.buyIn(g, { seat: 0, amount: 50 });
      Actions.buyIn(g, { seat: 1, amount: 50 });

      // Simulate a hand in progress where seat 1 is acting
      g.hand = {
        phase: "flop",
        collectedPot: 10,
        currentBet: 0,
        turn: { seat: 1, open: true },
        lastRaiseSize: 0,
      };
      g.actionClock.waitTicks = 60;
      g.actionClock.countdownTicks = 0;

      // Player 1 (seat 0) is waiting - should see callClock action on their own seat
      const view = playerView(g, p1);
      const p1Actions = view.seats[0].actions;
      const callClockAction = p1Actions.find((a) => a.action === "callClock");

      assert.ok(callClockAction, "callClock action should be available");
    });

    it("should NOT appear on acting player's own seat", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });
      Actions.buyIn(g, { seat: 0, amount: 50 });
      Actions.buyIn(g, { seat: 1, amount: 50 });

      // Simulate a hand in progress where seat 1 is acting
      g.hand = {
        phase: "flop",
        collectedPot: 10,
        currentBet: 0,
        turn: { seat: 1, open: true },
        lastRaiseSize: 0,
      };
      g.actionClock.waitTicks = 60;
      g.actionClock.countdownTicks = 0;

      // Player 2 (seat 1) is acting - should NOT see callClock on their own seat
      const view = playerView(g, p2);
      const p2Actions = view.seats[1].actions;
      const callClockAction = p2Actions.find((a) => a.action === "callClock");

      assert.ok(
        !callClockAction,
        "callClock should NOT appear for acting player",
      );
    });

    it("should NOT appear before 15 ticks have passed", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });
      Actions.buyIn(g, { seat: 0, amount: 50 });
      Actions.buyIn(g, { seat: 1, amount: 50 });

      // Simulate a hand where seat 1 started acting recently
      g.hand = {
        phase: "flop",
        collectedPot: 10,
        currentBet: 0,
        turn: { seat: 1, open: true },
        lastRaiseSize: 0,
      };
      g.actionClock.waitTicks = 10;
      g.actionClock.countdownTicks = 0;

      // Player 1 (seat 0) is waiting - should NOT see callClock yet
      const view = playerView(g, p1);
      const p1Actions = view.seats[0].actions;
      const callClockAction = p1Actions.find((a) => a.action === "callClock");

      assert.ok(
        !callClockAction,
        "callClock should NOT appear before 15 ticks",
      );
    });

    it("should NOT appear if clock is already called", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });
      Actions.buyIn(g, { seat: 0, amount: 50 });
      Actions.buyIn(g, { seat: 1, amount: 50 });

      // Simulate a hand where clock is already called
      g.hand = {
        phase: "flop",
        collectedPot: 10,
        currentBet: 0,
        turn: { seat: 1, open: true },
        lastRaiseSize: 0,
      };
      g.actionClock.waitTicks = 60;
      g.actionClock.countdownTicks = 5;

      // Player 1 (seat 0) should NOT see callClock again
      const view = playerView(g, p1);
      const p1Actions = view.seats[0].actions;
      const callClockAction = p1Actions.find((a) => a.action === "callClock");

      assert.ok(
        !callClockAction,
        "callClock should NOT appear if already called",
      );
    });

    it("should NOT appear when no one is acting", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });
      Actions.buyIn(g, { seat: 0, amount: 50 });
      Actions.buyIn(g, { seat: 1, amount: 50 });

      // Waiting phase - no one is acting
      g.hand = {
        phase: "waiting",
        collectedPot: 0,
        currentBet: 0,
        lastRaiseSize: 0,
      };
      g.actionClock.waitTicks = 0;
      g.actionClock.countdownTicks = 0;

      const view = playerView(g, p1);
      const p1Actions = view.seats[0].actions;
      const callClockAction = p1Actions.find((a) => a.action === "callClock");

      assert.ok(
        !callClockAction,
        "callClock should NOT appear when no one is acting",
      );
    });
  });

  describe("show card actions", function () {
    for (const [choice, shownCards] of [
      ["showCard1", [true, false]],
      ["showCard2", [false, true]],
      ["showBothCards", [true, true]],
    ]) {
      for (const folded of [false, true]) {
        it(`makes ${choice} final after ${folded ? "folding" : "the hand ends"}`, function () {
          const g = Game.create({ seats: 2 });
          const player = createPlayer();
          Actions.sit(g, { seat: 0, player });
          g.hand.phase = folded ? "flop" : "waiting";
          g.seats[0].cards = ["As", "Kh"];
          g.seats[0].totalInvested = 100;
          if (folded) {
            g.hand.turn = { seat: 0, open: true };
            Actions.fold(g, { seat: 0 });
          } else {
            g.seats[0].disclosure = { kind: "deciding", remainingTicks: 5 };
          }

          Actions[choice](g, { seat: 0 });

          const actions = playerView(g, player).seats[0].actions;
          for (const action of [
            "showCard1",
            "showCard2",
            "showBothCards",
            "muck",
          ]) {
            assert.ok(
              !actions.some((available) => available.action === action),
            );
            assert.throws(() => Actions[action](g, { seat: 0 }));
          }
          if (folded) {
            Actions.endHand(g);
            Actions.resolvePendingShows(g);
          }
          assert.deepEqual(
            faceUpCards(g, 0),
            ["As", "Kh"].filter((_, index) => shownCards[index]),
          );
        });
      }
    }

    it("only shows reveal actions after an invested fold", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      g.hand = {
        phase: "flop",
        collectedPot: 0,
        currentBet: 0,
        turn: { seat: 1, open: true },
        lastRaiseSize: 0,
      };
      g.seats[0].cards = ["As", "Kh"];
      g.seats[0].betting = "folded";
      g.seats[0].totalInvested = 100;
      g.seats[0].disclosure = { kind: "deciding", remainingTicks: 5 };

      const view = playerView(g, p1);

      assert.deepEqual(
        view.seats[0].actions.filter((a) =>
          ["muck", "showCard1", "showCard2", "showBothCards"].includes(
            a.action,
          ),
        ),
        [
          { action: "muck" },
          { action: "showCard1", cards: ["As"] },
          { action: "showCard2", cards: ["Kh"] },
          { action: "showBothCards", cards: ["As", "Kh"] },
        ],
      );

      g.hand.phase = "preflop";
      g.seats[0].totalInvested = 0;

      const actions = playerView(g, p1).seats[0].actions;

      assert.ok(!actions.some((action) => action.action === "muck"));
      assert.ok(!actions.some((action) => action.action === "showCard1"));
      assert.ok(!actions.some((action) => action.action === "showCard2"));
      assert.ok(!actions.some((action) => action.action === "showBothCards"));
    });

    it("removes reveal and muck actions after the decision resolves", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      g.hand.phase = "flop";
      g.hand.turn = { seat: 1, open: true };
      g.seats[0].cards = ["As", "Kh"];
      g.seats[0].betting = "folded";

      const actions = playerView(g, p1).seats[0].actions;

      assert.ok(!actions.some((action) => action.action === "muck"));
      assert.ok(!actions.some((action) => action.action === "showCard1"));
      assert.ok(!actions.some((action) => action.action === "showCard2"));
      assert.ok(!actions.some((action) => action.action === "showBothCards"));
    });

    it("does not show reveal actions when cards were already revealed at showdown", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      g.hand = {
        phase: "waiting",
        collectedPot: 0,
        currentBet: 0,
        lastRaiseSize: 0,
      };
      g.seats[0].cards = ["As", "Kh"];
      g.seats[0].disclosure = { kind: "revealed" };

      const view = playerView(g, p1);
      const p1Actions = view.seats[0].actions;

      assert.ok(!p1Actions.some((a) => a.action === "showCard1"));
      assert.ok(!p1Actions.some((a) => a.action === "showCard2"));
      assert.ok(!p1Actions.some((a) => a.action === "showBothCards"));
    });

    it("shows reveal and muck actions for an uncontested winner", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      g.hand = {
        phase: "waiting",
        collectedPot: 0,
        currentBet: 0,
        lastRaiseSize: 0,
      };
      g.seats[0].cards = ["As", "Kh"];
      g.seats[0].betting = "open";
      g.seats[0].totalInvested = 100;
      g.seats[0].disclosure = { kind: "deciding", remainingTicks: 5 };

      const view = playerView(g, p1);
      const p1Actions = view.seats[0].actions;

      assert.ok(p1Actions.some((a) => a.action === "showCard1"));
      assert.ok(p1Actions.some((a) => a.action === "showCard2"));
      assert.ok(p1Actions.some((a) => a.action === "showBothCards"));
      assert.ok(p1Actions.some((a) => a.action === "muck"));
    });
  });

  describe("sitting out actions", function () {
    it("should show sitIn for sitting out player with short stack", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      // Player has a short stack (less than big blind)
      g.seats[0].stack = 25; // Less than big blind of 50
      Seat.sitOut(g.seats[0]);

      g.hand = {
        phase: "waiting",
        collectedPot: 0,
        currentBet: 0,
      };

      const view = playerView(g, p1);
      const p1Actions = view.seats[0].actions;
      const sitInAction = p1Actions.find((a) => a.action === "sitIn");

      // Sitting out players should always be able to sit in
      // If they can't afford the big blind, they go all-in
      assert.ok(
        sitInAction,
        "sitIn should be available for sitting out player regardless of stack size",
      );
    });
  });

  describe("buyIn action", function () {
    it("is offered to a player who sits down at a cash table while a hand is in progress", function () {
      const g = Game.create({ seats: 3 });
      const latecomer = createPlayer();
      sitAndBuyInPlayers(g, [0, 1], 50);
      setupPreflop(g);

      Actions.sit(g, { seat: 2, player: latecomer });

      const actions = playerView(g, latecomer).seats[2].actions;
      assert.ok(
        actions.some((a) => a.action === "buyIn"),
        `buyIn should be offered mid-hand, got: ${actions.map((a) => a.action).join(", ")}`,
      );
    });
  });
});
