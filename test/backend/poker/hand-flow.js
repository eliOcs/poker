import { describe, it, beforeEach } from "node:test";
import assert from "node:assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import * as Betting from "../../../src/backend/poker/betting.js";
import {
  drainGenerator,
  seatView,
  showdownWithAcesForSeatZero,
  spectatorView,
} from "./test-helpers.js";

describe("hand flow", () => {
  let game;

  beforeEach(() => {
    game = Game.create({ seats: 6, blinds: { ante: 0, small: 25, big: 50 } });
    // Set up 3 players
    game.seats[0] = Seat.occupied({ id: "player1" }, 1000);
    game.seats[2] = Seat.occupied({ id: "player2" }, 1000);
    game.seats[4] = Seat.occupied({ id: "player3" }, 1000);
    game.button = 0;
  });

  describe("startHand", () => {
    it("deals a whole hand of distinct cards after a short deck", () => {
      game.deck = game.deck.slice(0, 10);

      Actions.startHand(game);
      drainGenerator(Actions.dealPreflop(game));
      drainGenerator(Actions.dealFlop(game));
      drainGenerator(Actions.dealTurn(game));
      drainGenerator(Actions.dealRiver(game));

      const dealt = [
        ...spectatorView(game).board.cards,
        ...[0, 2, 4].flatMap((seatIndex) => seatView(game, seatIndex).cards),
      ];
      assert.equal(new Set(dealt).size, 11);
      assert.ok(dealt.every((card) => /^[2-9TJQKA][shdc]$/.test(card)));
    });

    it("should reset board", () => {
      game.board.cards = [
        { rank: "ace", suit: "spades" },
        { rank: "king", suit: "hearts" },
      ];

      Actions.startHand(game);

      assert.deepEqual(spectatorView(game).board.cards, []);
    });

    it("should set phase to preflop", () => {
      Actions.startHand(game);

      assert.equal(spectatorView(game).hand.phase, "preflop");
    });

    it("should reset pot", () => {
      game.hand.collectedPot = 500;

      Actions.startHand(game);

      assert.equal(spectatorView(game).hand.collectedPot, 0);
    });

    it("should reset seat states", () => {
      game.seats[0].folded = true;
      game.seats[0].bet = 100;
      game.seats[0].cards = [{ rank: "ace", suit: "spades" }];
      game.seats[0].totalInvested = 200;
      game.seats[0].allIn = true;

      Actions.startHand(game);

      assert.equal(seatView(game, 0).folded, false);
      assert.equal(seatView(game, 0).bet, 0);
      assert.deepEqual(seatView(game, 0).cards, []);
      assert.equal(seatView(game, 0).allIn, false);
    });

    it("pays out only the chips put in during the current hand", () => {
      game.seats[0].totalInvested = 200;

      Actions.startHand(game);
      for (const seatIndex of [0, 2, 4]) game.seats[seatIndex].bet = 50;
      Betting.collectBets(game);

      const stackBefore = seatView(game, 0).stack;
      showdownWithAcesForSeatZero(game);
      assert.equal(seatView(game, 0).stack, stackBefore + 150);
    });

    it("should throw if less than 2 players with chips", () => {
      game.seats[0].stack = 0;
      game.seats[2].stack = 0;

      assert.throws(() => Actions.startHand(game), /at least 2 players/);
    });
  });

  describe("endHand", () => {
    it("should set phase to waiting", () => {
      game.hand.phase = "showdown";

      Actions.endHand(game);

      assert.equal(spectatorView(game).hand.phase, "waiting");
    });

    it("should reset pot", () => {
      game.hand.collectedPot = 500;

      Actions.endHand(game);

      assert.equal(spectatorView(game).hand.collectedPot, 0);
    });

    it("should keep the button on the previous dealer", () => {
      game.button = 0;

      Actions.endHand(game);

      assert.equal(spectatorView(game).button, 0);
    });
  });

  describe("moveButton", () => {
    it("should move to next occupied seat", () => {
      game.button = 0;

      Actions.moveButton(game);

      assert.equal(spectatorView(game).button, 2);
    });

    it("should wrap around", () => {
      game.button = 4;

      Actions.moveButton(game);

      assert.equal(spectatorView(game).button, 0);
    });

    it("should skip empty seats", () => {
      game.button = 0;
      // Seats 1, 3, 5 are already empty
      // Next after 0 is 2

      Actions.moveButton(game);

      assert.equal(spectatorView(game).button, 2);
    });
  });

  describe("dealTurn", () => {
    it("should deal one card to board", () => {
      game.board.cards = [
        { rank: "ace", suit: "spades" },
        { rank: "king", suit: "hearts" },
        { rank: "queen", suit: "diamonds" },
      ];

      const gen = Actions.dealTurn(game);
      gen.next();

      assert.equal(spectatorView(game).board.cards.length, 4);
    });
  });

  describe("dealRiver", () => {
    it("should deal one card to board", () => {
      game.board.cards = [
        { rank: "ace", suit: "spades" },
        { rank: "king", suit: "hearts" },
        { rank: "queen", suit: "diamonds" },
        { rank: "jack", suit: "clubs" },
      ];

      const gen = Actions.dealRiver(game);
      gen.next();

      assert.equal(spectatorView(game).board.cards.length, 5);
    });
  });

  describe("full hand flow", () => {
    it("should complete preflop deal", () => {
      Actions.startHand(game);

      // Post blinds
      const blindsGen = Actions.blinds(game);
      blindsGen.next();
      blindsGen.next();

      assert.equal(seatView(game, 2).bet, 25);
      assert.equal(seatView(game, 4).bet, 50);

      // Deal preflop
      const dealGen = Actions.dealPreflop(game);
      // Exhaust the generator
      while (!dealGen.next().done);

      // Each player should have 2 cards
      assert.equal(seatView(game, 0).cards.length, 2);
      assert.equal(seatView(game, 2).cards.length, 2);
      assert.equal(seatView(game, 4).cards.length, 2);
    });

    it("should complete flop deal", () => {
      Actions.startHand(game);

      const dealGen = Actions.dealFlop(game);
      while (!dealGen.next().done);

      assert.equal(spectatorView(game).board.cards.length, 3);
    });
  });
});
