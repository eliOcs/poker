import { describe, it, beforeEach } from "node:test";
import assert from "node:assert";
import * as Actions from "../../../src/backend/poker/actions.js";
import * as Betting from "../../../src/backend/poker/betting.js";
import {
  createGameWithPlayers,
  offersShowOrMuck,
  raiseOffered,
  seatView,
  spectatorView,
} from "./test-helpers.js";
import { openTurn } from "../../../src/backend/poker/game-flow.js";

describe("betting actions", () => {
  let game;

  beforeEach(() => {
    game = createGameWithPlayers();
    // Start a betting round
    Betting.startBettingRound(game, "flop");
  });

  describe("check", () => {
    it("should be valid when no bet to call", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 0;
      game.seats[2].bet = 0;

      Actions.check(game, { seat: 2 });

      // Should advance to next player
      assert.equal(spectatorView(game).hand.actingSeat, 4);
    });

    it("should throw when not player turn", () => {
      game.hand.turn = { seat: 2, open: true };

      assert.throws(() => Actions.check(game, { seat: 4 }), /not your turn/);
    });

    it("should throw when there is a bet to call", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 50;
      game.seats[2].bet = 0;

      assert.throws(() => Actions.check(game, { seat: 2 }), /cannot check/);
    });
  });

  describe("bet", () => {
    it("should place a bet when valid", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 0;

      Actions.bet(game, { seat: 2, amount: 100 });

      assert.equal(seatView(game, 2).bet, 100);
      assert.equal(seatView(game, 2).stack, 900);
      assert.equal(spectatorView(game).hand.currentBet, 100);
    });

    it("should throw when not player turn", () => {
      game.hand.turn = { seat: 2, open: true };

      assert.throws(
        () => Actions.bet(game, { seat: 4, amount: 100 }),
        /not your turn/,
      );
    });

    it("should throw when there is already a bet", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 50;

      assert.throws(
        () => Actions.bet(game, { seat: 2, amount: 100 }),
        /already a bet/,
      );
    });

    it("should throw when bet is less than big blind", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 0;

      assert.throws(
        () => Actions.bet(game, { seat: 2, amount: 25 }),
        /at least the big blind/,
      );
    });

    it("should throw when bet exceeds stack", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 0;

      assert.throws(
        () => Actions.bet(game, { seat: 2, amount: 2000 }),
        /exceed stack/,
      );
    });

    it("should throw when the bet is not a multiple of the smallest chip", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 0;

      assert.throws(
        () => Actions.bet(game, { seat: 2, amount: 60 }),
        /multiple of 25/,
      );
    });

    it("should accept an odd stack as a bet of everything", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 0;
      game.seats[2].stack = 1010;

      Actions.bet(game, { seat: 2, amount: 1010 });

      assert.equal(seatView(game, 2).allIn, true);
    });

    it("should set allIn when betting entire stack", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 0;

      Actions.bet(game, { seat: 2, amount: 1000 });

      assert.equal(seatView(game, 2).allIn, true);
      assert.equal(seatView(game, 2).stack, 0);
    });
  });

  describe("call", () => {
    it("should match current bet", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 100;
      game.seats[2].bet = 0;

      Actions.call(game, { seat: 2 });

      assert.equal(seatView(game, 2).bet, 100);
      assert.equal(seatView(game, 2).stack, 900);
    });

    it("should throw when nothing to call", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 0;

      assert.throws(() => Actions.call(game, { seat: 2 }), /nothing to call/);
    });

    it("should go all-in if stack is less than call amount", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 2000;
      game.seats[2].bet = 0;
      game.seats[2].stack = 500;

      Actions.call(game, { seat: 2 });

      assert.equal(seatView(game, 2).bet, 500);
      assert.equal(seatView(game, 2).stack, 0);
      assert.equal(seatView(game, 2).allIn, true);
    });
  });

  describe("raise", () => {
    it("should raise the bet", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 50;
      game.hand.lastRaiseSize = 50;
      game.seats[2].bet = 0;

      Actions.raise(game, { seat: 2, amount: 150 }); // Min raise is 100

      assert.equal(seatView(game, 2).bet, 150);
      assert.equal(seatView(game, 2).stack, 850);
      assert.equal(spectatorView(game).hand.currentBet, 150);
      openTurn(game);
      assert.equal(raiseOffered(game, 4)?.min, 150 + 100);
    });

    it("should put a player who raises their whole stack all-in", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 50;
      game.hand.lastRaiseSize = 50;
      game.seats[2].bet = 0;

      Actions.raise(game, { seat: 2, amount: 1000 });

      assert.equal(seatView(game, 2).stack, 0);
      assert.equal(seatView(game, 2).allIn, true);
      assert.equal(seatView(game, 2).lastAction, "all-in");
    });

    it("should throw when raise is too small", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 100;
      game.hand.lastRaiseSize = 50;
      game.seats[2].bet = 0;

      assert.throws(
        () => Actions.raise(game, { seat: 2, amount: 120 }),
        /at least/,
      );
    });

    it("should throw when the raise is not a multiple of the smallest chip", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 50;
      game.hand.lastRaiseSize = 50;
      game.seats[2].bet = 0;

      assert.throws(
        () => Actions.raise(game, { seat: 2, amount: 160 }),
        /multiple of 25/,
      );
    });

    it("should allow the minimum raise over an odd short all-in, then whole chips", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 137;
      game.hand.lastRaiseSize = 50;
      game.seats[2].bet = 0;

      assert.throws(
        () => Actions.raise(game, { seat: 2, amount: 190 }),
        /multiple of 25/,
      );
      Actions.raise(game, { seat: 2, amount: 187 });

      assert.equal(spectatorView(game).hand.currentBet, 187);
    });

    it("should throw when raise exceeds stack", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 50;
      game.hand.lastRaiseSize = 50;
      game.seats[2].bet = 0;

      assert.throws(
        () => Actions.raise(game, { seat: 2, amount: 2000 }),
        /exceed stack/,
      );
    });
  });

  describe("fold", () => {
    it("should mark player as folded and keep cards", () => {
      game.hand.turn = { seat: 2, open: true };
      game.seats[2].totalInvested = 100;
      game.seats[2].cards = ["As", "Kh"];

      Actions.fold(game, { seat: 2 });

      assert.equal(seatView(game, 2).folded, true);
      assert.equal(offersShowOrMuck(game, 2), true);
      assert.deepEqual(seatView(game, 2).cards, ["As", "Kh"]);
    });

    it("should not offer a show-or-muck decision after a free preflop fold", () => {
      game.hand.phase = "preflop";
      game.hand.turn = { seat: 2, open: true };
      game.seats[2].cards = ["As", "Kh"];

      Actions.fold(game, { seat: 2 });

      assert.equal(seatView(game, 2).folded, true);
      assert.equal(offersShowOrMuck(game, 2), false);
    });

    it("should throw when not player turn", () => {
      game.hand.turn = { seat: 2, open: true };

      assert.throws(() => Actions.fold(game, { seat: 4 }), /not your turn/);
    });
  });

  describe("show cards", () => {
    it("should hold back one card shown after folding until the hand ends", () => {
      game.hand.turn = { seat: 2, open: true };
      game.seats[2].bet = 50;
      game.seats[2].cards = ["As", "Kh"];
      Actions.fold(game, { seat: 2 });

      assert.deepEqual(Actions.showCard1(game, { seat: 2 }), []);
      assert.equal(offersShowOrMuck(game, 2), false);
      assert.deepEqual(spectatorView(game).seats[2].cards, []);

      Actions.endHand(game);
      const [reveal] = Actions.resolvePendingShows(game);

      assert.deepEqual(reveal?.cards, ["As"]);
      assert.deepEqual(spectatorView(game).seats[2].cards, ["As", "??"]);
      assert.equal(offersShowOrMuck(game, 2), false);
    });

    it("should allow mucking during the post-fold decision window", () => {
      game.hand.turn = { seat: 2, open: true };
      game.seats[2].totalInvested = 100;
      game.seats[2].cards = ["As", "Kh"];
      Actions.fold(game, { seat: 2 });

      assert.equal(offersShowOrMuck(game, 2), true);

      Actions.muck(game, { seat: 2 });

      assert.equal(offersShowOrMuck(game, 2), false);
      assert.throws(
        () => Actions.showCard1(game, { seat: 2 }),
        /after folding or hand ends/,
      );

      game.hand.phase = "waiting";
      assert.throws(
        () => Actions.showCard1(game, { seat: 2 }),
        /after folding or hand ends/,
      );
    });

    it("should allow showing both cards after hand ends", () => {
      game.hand.phase = "waiting";
      game.seats[2].disclosure = { kind: "deciding", remainingTicks: 5 };
      game.seats[2].totalInvested = 100;
      game.seats[2].cards = ["As", "Kh"];

      const shown = Actions.showBothCards(game, { seat: 2 });

      assert.deepEqual(shown, ["As", "Kh"]);
      assert.deepEqual(spectatorView(game).seats[2].cards, ["As", "Kh"]);
    });

    it("should reject showing cards without investing in the pot", () => {
      game.hand.phase = "waiting";
      game.seats[2].disclosure = { kind: "deciding", remainingTicks: 5 };
      game.seats[2].cards = ["As", "Kh"];

      assert.throws(
        () => Actions.showBothCards(game, { seat: 2 }),
        /must invest chips/,
      );
    });

    it("should reject showing cards while still active in hand", () => {
      game.hand.phase = "flop";
      game.hand.turn = { seat: 4, open: true };
      game.seats[2].betting = "open";
      game.seats[2].cards = ["As", "Kh"];

      assert.throws(
        () => Actions.showCard1(game, { seat: 2 }),
        /after folding or hand ends/,
      );
    });
  });

  describe("allIn", () => {
    it("should commit entire stack", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 50;
      game.seats[2].bet = 0;

      Actions.allIn(game, { seat: 2 });

      assert.equal(seatView(game, 2).bet, 1000);
      assert.equal(seatView(game, 2).stack, 0);
      assert.equal(seatView(game, 2).allIn, true);
    });

    it("should update current bet if higher", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 50;
      game.seats[2].bet = 0;

      Actions.allIn(game, { seat: 2 });

      assert.equal(spectatorView(game).hand.currentBet, 1000);
    });

    it("keeps the minimum raise when an all-in falls short of a call", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 800;
      game.hand.lastRaiseSize = 400;
      game.seats[2].bet = 0;
      game.seats[2].stack = 500;
      game.seats[4].stack = 5000;

      Actions.allIn(game, { seat: 2 });

      assert.equal(spectatorView(game).hand.currentBet, 800);
      openTurn(game);
      assert.equal(raiseOffered(game, 4)?.min, 1200);
    });
  });

  describe("turn order", () => {
    it("should cycle through players", () => {
      game.hand.turn = { seat: 2, open: true };
      game.hand.currentBet = 0;

      Actions.check(game, { seat: 2 });
      assert.equal(spectatorView(game).hand.actingSeat, 4);

      Actions.check(game, { seat: 4 });
      assert.equal(spectatorView(game).hand.actingSeat, 0);
    });

    it("should skip folded players", () => {
      game.hand.turn = { seat: 2, open: true };
      game.seats[4].betting = "folded";
      game.hand.currentBet = 0;

      Actions.check(game, { seat: 2 });
      assert.equal(spectatorView(game).hand.actingSeat, 0);
    });

    it("should skip all-in players", () => {
      game.hand.turn = { seat: 2, open: true };
      game.seats[4].betting = "all-in";
      game.hand.currentBet = 0;

      Actions.check(game, { seat: 2 });
      assert.equal(spectatorView(game).hand.actingSeat, 0);
    });

    it("should give the last raiser the chance to call a short all-in", () => {
      // Flop, first to act is seat 2. A full re-raise over 400 needs 700.
      game.seats[4].stack = 600;
      Actions.bet(game, { seat: 2, amount: 400 });
      Actions.allIn(game, { seat: 4 });
      Actions.call(game, { seat: 0 });

      assert.equal(spectatorView(game).hand.actingSeat, 2);
      Actions.call(game, { seat: 2 });
      assert.equal(spectatorView(game).hand.actingSeat, undefined);
      assert.deepEqual(
        [0, 2, 4].map((seat) => seatView(game, seat).bet),
        [600, 600, 600],
      );
    });

    it("lets a player who has acted only call or fold after a short all-in", () => {
      for (const seat of [0, 2]) game.seats[seat].stack = 5000;
      game.seats[4].stack = 600;
      Actions.bet(game, { seat: 2, amount: 400 });
      Actions.allIn(game, { seat: 4 });
      openTurn(game);
      assert.equal(raiseOffered(game, 0)?.min, 1000, "has not acted yet");
      Actions.call(game, { seat: 0 });
      openTurn(game);

      assert.deepEqual(
        seatView(game, 2)
          .actions.map(({ action }) => action)
          .filter((action) => !["chat", "emote"].includes(action)),
        ["call", "fold"],
      );
      assert.throws(
        () => Actions.raise(game, { seat: 2, amount: 1000 }),
        /cannot raise again/,
      );
      assert.throws(
        () => Actions.allIn(game, { seat: 2 }),
        /cannot raise again/,
      );
      assert.equal(seatView(game, 2).stack, 4600);
    });

    it("lets a player who has acted go all-in to call a short all-in", () => {
      game.seats[0].stack = 5000;
      game.seats[2].stack = 500;
      game.seats[4].stack = 600;
      Actions.bet(game, { seat: 2, amount: 400 });
      Actions.allIn(game, { seat: 4 });
      Actions.call(game, { seat: 0 });
      openTurn(game);

      Actions.allIn(game, { seat: 2 });

      assert.equal(seatView(game, 2).bet, 500);
    });

    it("reopens the betting once short all-ins add up to a full raise", () => {
      game.seats[3] = {
        ...game.seats[4],
        player: { id: "fourth", name: "Fourth" },
        stack: 600,
      };
      game.seats[4].stack = 800;
      for (const seat of [0, 2]) game.seats[seat].stack = 5000;
      Actions.bet(game, { seat: 2, amount: 400 });
      Actions.allIn(game, { seat: 3 });
      Actions.allIn(game, { seat: 4 });
      Actions.call(game, { seat: 0 });
      openTurn(game);

      assert.equal(raiseOffered(game, 2)?.min, 1200);
    });

    it("should end the round once everyone has acted and matched the bet", () => {
      Actions.check(game, { seat: 2 });
      Actions.bet(game, { seat: 4, amount: 100 });
      Actions.call(game, { seat: 0 });
      assert.equal(spectatorView(game).hand.actingSeat, 2);

      Actions.call(game, { seat: 2 });

      assert.equal(spectatorView(game).hand.actingSeat, undefined);
    });
  });
});
