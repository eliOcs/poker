import { describe, it } from "node:test";
import * as assert from "assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as User from "../../../src/backend/user.js";
import * as Player from "../../../src/backend/poker/player.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import { collectBets } from "../../../src/backend/poker/betting.js";
import playerView from "../../../src/backend/poker/player-view.js";
import {
  createHeadsUpGame,
  seatView,
  setupPreflop,
  spectatorView,
  ticksUntilNextHandIsDue,
} from "./test-helpers.js";

/** Helper to create a test player */
function createPlayer() {
  return Player.fromUser(User.create());
}

describe("Player View", function () {
  it("keeps the pots stable before, during, and after collecting bets", () => {
    const game = Game.create({ seats: 4 });
    const player = createPlayer();
    for (const seat of [0, 1, 2]) {
      Actions.sit(game, { seat, player: seat === 0 ? player : createPlayer() });
      game.seats[seat].totalInvested = 5000;
    }
    game.hand.phase = "flop";
    game.hand.collectedPot = 15000;
    game.seats[0].bet = 5000;
    game.seats[1].bet = 2000;
    game.seats[1].betting = "all-in";
    game.seats[2].bet = 5000;

    const before = playerView(game, player).hand;
    assert.deepEqual(before.pots, [15000]);
    assert.equal(before.totalPot, 27000);

    game.collectingBets = "sweeping";
    const during = playerView(game, player).hand;
    assert.deepEqual(during.pots, [21000, 6000]);
    assert.equal(during.totalPot, 27000);

    collectBets(game);
    game.collectingBets = undefined;
    const after = playerView(game, player).hand;
    assert.deepEqual(after.pots, [21000, 6000]);
    assert.equal(after.totalPot, 27000);
  });

  it("leaves a bet nobody called out of the pots", () => {
    const game = Game.create({ seats: 2 });
    const player = createPlayer();
    Actions.sit(game, { seat: 0, player });
    Actions.sit(game, { seat: 1, player: createPlayer() });
    game.seats[0].totalInvested = 1000;
    game.seats[1].totalInvested = 300;
    game.seats[1].betting = "all-in";
    game.hand.phase = "river";
    game.hand.collectedPot = 1300;

    assert.deepEqual(playerView(game, player).hand.pots, [600]);
  });

  describe("Seat", function () {
    it("add sit action to empty seats", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      const p2View = playerView(g, p2);
      assert.deepEqual(p2View.seats[0].actions, []);
      assert.deepEqual(p2View.seats[1].actions, [{ action: "sit", seat: 1 }]);
    });

    it("hides the last action of a player who must act again", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });
      Actions.buyIn(g, { seat: 0, amount: 100 });
      Actions.buyIn(g, { seat: 1, amount: 100 });
      setupPreflop(g);

      const opener = spectatorView(g).hand.actingSeat;
      Actions.raise(g, { seat: opener, amount: 150 });
      const reraiser = spectatorView(g).hand.actingSeat;
      Actions.raise(g, { seat: reraiser, amount: 450 });
      assert.equal(spectatorView(g).hand.actingSeat, opener);

      for (const viewer of [p1, p2]) {
        const seats = playerView(g, viewer).seats;
        assert.equal(seats[opener].lastAction, undefined);
        assert.equal(seats[reraiser].lastAction, "raise");
      }
    });
  });

  describe("a player left without chips", function () {
    it("is offered no buy-in at a tournament", function () {
      const g = Game.createTournament();
      for (const seat of [0, 1, 2]) {
        Actions.sit(g, { seat, player: createPlayer() });
      }
      g.seats[0].stack = 0;

      const actions = seatView(g, 0).actions.map(({ action }) => action);

      assert.ok(!actions.includes("buyIn"));
    });
  });

  describe("countdown", function () {
    it("shows the countdown before the first hand", () => {
      const game = createHeadsUpGame();
      Actions.start(game);

      const view = playerView(game, game.seats[0].player);

      assert.equal(view.countdown, 5);
    });

    it("does not count down between hands, also once the table clears", () => {
      const game = createHeadsUpGame();
      const player = game.seats[0].player;
      Game.startHand(game);
      Actions.fold(game, { seat: spectatorView(game).hand.actingSeat });
      Game.processGameFlow(game);

      assert.equal(playerView(game, player).countdown, undefined);
      Game.clearTable(game);
      assert.equal(playerView(game, player).countdown, undefined);
      assert.equal(ticksUntilNextHandIsDue(game), 5);
    });
  });

  describe("winnerMessage", function () {
    it("should include winnerMessage when set", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });

      g.winnerMessage = {
        playerName: "player1",
        handRank: "Pair of Aces",
        amount: 100,
      };

      const view = playerView(g, p1);

      assert.deepEqual(view.winnerMessage, {
        playerName: "player1",
        handRank: "Pair of Aces",
        amount: 100,
      });
    });

    it("should be null when no winner message", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });

      const view = playerView(g, p1);

      assert.equal(view.winnerMessage, null);
    });

    it("should include winnerMessage without handRank for fold wins", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });

      g.winnerMessage = {
        playerName: "player1",
        handRank: null,
        amount: 75,
      };

      const view = playerView(g, p1);

      assert.equal(view.winnerMessage.playerName, "player1");
      assert.equal(view.winnerMessage.handRank, null);
      assert.equal(view.winnerMessage.amount, 75);
    });
  });

  describe("card visibility", function () {
    it("shows opponent cards when they were revealed at showdown", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      // Simulate post-showdown state
      g.hand = {
        phase: "waiting",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["As", "Kh"];
      g.seats[1].cards = ["Qd", "Jc"];
      // Both players revealed cards at showdown
      g.seats[0].disclosure = { kind: "revealed" };
      g.seats[1].disclosure = { kind: "revealed" };

      const view = playerView(g, p1);

      // Own cards should be visible
      assert.equal(view.seats[0].cards[0], "As");
      // Opponent cards should also be visible (they were revealed at showdown)
      assert.equal(view.seats[1].cards[0], "Qd");
      assert.equal(view.seats[1].cards[1], "Jc");
    });

    it("hides opponent cards when they folded (not revealed)", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      // Simulate post-hand state where opponent folded
      g.hand = {
        phase: "waiting",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["As", "Kh"];
      g.seats[1].cards = ["Qd", "Jc"];
      // Opponent folded, cards not revealed
      g.seats[0].disclosure = { kind: "hidden" };
      g.seats[1].disclosure = { kind: "hidden" };

      const view = playerView(g, p1);

      // Own cards should be visible
      assert.equal(view.seats[0].cards[0], "As");
      // Opponent cards should be hidden (not revealed)
      assert.equal(view.seats[1].cards[0], "??");
      assert.equal(view.seats[1].cards[1], "??");
    });

    it("hides winner cards when they won by fold", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      // Simulate post-hand state where p1 won by fold
      g.hand = {
        phase: "waiting",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["As", "Kh"];
      g.seats[1].cards = ["Qd", "Jc"];
      g.seats[1].betting = "folded";
      // Winner has handResult but cards not revealed (won by fold)
      g.seats[0].handResult = 100;
      g.seats[0].disclosure = { kind: "hidden" };

      const view = playerView(g, p2);

      // Winner's cards should be hidden from opponent (won by fold)
      assert.equal(view.seats[0].cards[0], "??");
      assert.equal(view.seats[0].cards[1], "??");
    });

    it("shows only voluntarily revealed opponent card after fold", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      g.hand = {
        phase: "flop",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["As", "Kh"];
      g.seats[1].cards = ["Qd", "Jc"];
      g.seats[1].betting = "folded";
      g.seats[1].disclosure = {
        kind: "shown",
        show: [true, false],
        remainingTicks: 5,
      };

      const view = playerView(g, p1);

      assert.equal(view.seats[1].cards[0], "Qd");
      assert.equal(view.seats[1].cards[1], "??");
    });

    it("shows all cards during showdown phase", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      g.hand = {
        phase: "showdown",
        collectedPot: 200,
        currentBet: 0,
      };
      g.seats[0].cards = ["As", "Kh"];
      g.seats[1].cards = ["Qd", "Jc"];

      const view = playerView(g, p1);

      // All cards should be visible during showdown phase
      assert.equal(view.seats[0].cards[0], "As");
      assert.equal(view.seats[1].cards[0], "Qd");
    });
  });

  describe("handRank calculation", function () {
    it("calculates handRank for 7 cards (2 hole + 5 board)", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });

      g.hand = {
        phase: "showdown",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["As", "Ah"];
      g.board = {
        cards: ["Ac", "Kd", "9c", "5h", "2s"],
      };

      const view = playerView(g, p1);

      assert.ok(view.seats[0].handRank);
      assert.ok(view.seats[0].handRank.includes("Three"));
      assert.ok(view.seats[0].handRank.includes("A"));
    });

    it("keeps the odds of final hands to bot tables, where nobody else plays", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      g.seats[0].cards = ["As", "Ks"];
      g.board = { cards: ["Qs", "7d", "2s"] };

      const seat = playerView(g, p1).seats[0];

      assert.equal(seat.riverOdds, undefined);
    });

    it("names the hand category alongside the hand rank", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });

      g.hand = {
        phase: "preflop",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["7s", "7h"];
      assert.equal(playerView(g, p1).seats[0].handName, "pair");

      g.hand.phase = "flop";
      g.board = { cards: ["7c", "Kd", "Kc"] };
      const view = playerView(g, p1);
      assert.equal(view.seats[0].handRank, "Full House, 7s over Ks");
      assert.equal(view.seats[0].handName, "full house");
    });

    it("calculates flush correctly with 7 cards", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });

      g.hand = {
        phase: "showdown",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["Ah", "2h"];
      g.board = {
        cards: ["Kh", "Qh", "Jh", "5s", "3d"],
      };

      const view = playerView(g, p1);

      assert.ok(view.seats[0].handRank);
      assert.ok(view.seats[0].handRank.includes("Flush"));
    });

    it("calculates straight correctly with 7 cards", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });

      g.hand = {
        phase: "showdown",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["9s", "8h"];
      g.board = {
        cards: ["7c", "6d", "5h", "2s", "Ad"],
      };

      const view = playerView(g, p1);

      assert.ok(view.seats[0].handRank);
      assert.ok(view.seats[0].handRank.includes("Straight"));
    });

    it("calculates full house correctly with 7 cards", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });

      g.hand = {
        phase: "showdown",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["Ks", "Kh"];
      g.board = {
        cards: ["Kc", "Qd", "Qh", "5s", "3d"],
      };

      const view = playerView(g, p1);

      assert.ok(view.seats[0].handRank);
      assert.ok(view.seats[0].handRank.includes("Full House"));
    });

    it("does not calculate handRank for folded players", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });

      g.hand = {
        phase: "showdown",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["As", "Ah"];
      g.seats[0].betting = "folded";
      g.board = {
        cards: ["Kd", "Qc", "Jh", "Ts", "9c"],
      };

      const view = playerView(g, p1);

      assert.equal(view.seats[0].handRank, null);
    });
  });

  describe("winningCards", function () {
    it("includes winningCards in view for winning seats", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      g.hand = {
        phase: "waiting",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["As", "Ah"];
      g.seats[0].handResult = 100;
      g.seats[0].winningCards = ["As", "Ah", "Ac", "Ad", "Kh"];

      const view = playerView(g, p1);

      assert.ok(view.seats[0].winningCards);
      assert.equal(view.seats[0].winningCards.length, 5);
    });

    it("does not include winningCards for losing seats", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });

      g.hand = {
        phase: "waiting",
        collectedPot: 0,
        currentBet: 0,
      };
      g.seats[0].cards = ["As", "Ah"];
      g.seats[0].handResult = 100;
      g.seats[0].winningCards = ["As", "Ah", "Ac", "Ad", "Kh"];

      g.seats[1].cards = ["2c", "3d"];
      g.seats[1].handResult = -100;
      g.seats[1].winningCards = null;

      const view = playerView(g, p1);

      assert.equal(view.seats[1].winningCards, null);
    });
  });

  describe("preflop betting actions", function () {
    it("should NOT show check for player who hasn't matched the big blind", function () {
      const g = Game.create({ seats: 3 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      const p3 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });
      Actions.sit(g, { seat: 2, player: p3 });
      Actions.buyIn(g, { seat: 0, amount: 50 });
      Actions.buyIn(g, { seat: 1, amount: 50 });
      Actions.buyIn(g, { seat: 2, amount: 50 });

      // Simulate preflop with blinds posted
      // Button at seat 0, SB at seat 1 ($0.25), BB at seat 2 ($0.50)
      g.button = 0;
      g.blinds = { small: 25, big: 50, ante: 0 };
      g.seats[1].bet = 25; // SB posted
      g.seats[2].bet = 50; // BB posted
      g.hand = {
        phase: "preflop",
        collectedPot: 0,
        currentBet: 50, // Big blind amount
        turn: { seat: 0, open: true }, // UTG (button in 3-handed) to act
        lastRaiseSize: 50,
      };

      // Player at seat 0 (UTG) hasn't posted anything (bet = 0)
      // They should NOT be able to check, only call/raise/fold
      const view = playerView(g, p1);
      const p1Actions = view.seats[0].actions;

      const checkAction = p1Actions.find((a) => a.action === "check");
      const callAction = p1Actions.find((a) => a.action === "call");
      const foldAction = p1Actions.find((a) => a.action === "fold");

      assert.ok(
        !checkAction,
        "check should NOT be available preflop for player who hasn't posted",
      );
      assert.ok(callAction, "call should be available");
      assert.ok(foldAction, "fold should be available");
    });

    it("should show check for big blind when all players have called", function () {
      const g = Game.create({ seats: 2 });
      const p1 = createPlayer();
      const p2 = createPlayer();
      Actions.sit(g, { seat: 0, player: p1 });
      Actions.sit(g, { seat: 1, player: p2 });
      Actions.buyIn(g, { seat: 0, amount: 50 });
      Actions.buyIn(g, { seat: 1, amount: 50 });

      // Heads-up: button posts SB, other posts BB
      // Button has called, now BB has option
      g.button = 0;
      g.blinds = { small: 25, big: 50, ante: 0 };
      g.seats[0].bet = 50; // SB called to 50
      g.seats[1].bet = 50; // BB posted 50
      g.hand = {
        phase: "preflop",
        collectedPot: 0,
        currentBet: 50,
        turn: { seat: 1, open: true }, // BB to act (their option)
        lastRaiseSize: 50,
      };

      // BB can check (their bet matches currentBet)
      const view = playerView(g, p2);
      const p2Actions = view.seats[1].actions;

      const checkAction = p2Actions.find((a) => a.action === "check");
      assert.ok(
        checkAction,
        "check should be available for BB when all bets matched",
      );
    });
  });
});
