import { describe, it, before, beforeEach } from "node:test";
import assert from "assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import * as User from "../../../src/backend/user.js";
import * as Player from "../../../src/backend/poker/player.js";
import * as HandHistory from "../../../src/backend/poker/hand-history/index.js";
import {
  sit,
  buyIn,
  blinds,
  call,
  fold,
} from "../../../src/backend/poker/actions.js";
import {
  drainGenerator,
  runClock,
  setupPreflop,
  seatView,
  spectatorView,
} from "./test-helpers.js";

/** Helper to create a test player */
function createPlayer() {
  return Player.fromUser(User.create());
}

describe("blinds", function () {
  let g;
  let b;
  before(function () {
    g = Game.create({ blinds: { small: 25, big: 50 } });
    sit(g, { seat: 0, player: createPlayer() });
    buyIn(g, { seat: 0, amount: 1000 });
    sit(g, { seat: 1, player: createPlayer() });
    buyIn(g, { seat: 1, amount: 1000 });
    b = blinds(g);
  });

  // Heads-up: button (seat 0) posts small blind
  it("should force small blind for button in heads-up", function () {
    b.next();
    assert.equal(seatView(g, 0).bet, 25);
    assert.equal(seatView(g, 0).stack, 50000 - 25);
  });

  // Heads-up: player after button posts big blind
  it("should force big blind for player after button in heads-up", function () {
    b.next();
    assert.equal(seatView(g, 1).bet, 50);
    assert.equal(seatView(g, 1).stack, 50000 - 50);
  });
});

describe("blinds that take a whole stack", function () {
  let game;

  /**
   * Heads-up: seat 0 is the button and posts the small blind, seat 1 posts
   * the big blind.
   * @param {{ buttonStack: number, bigBlindStack: number }} stacks
   */
  function seatHeadsUp({ buttonStack, bigBlindStack }) {
    game = Game.create({ seats: 2, blinds: { ante: 0, small: 25, big: 50 } });
    sit(game, { seat: 0, player: createPlayer() });
    buyIn(game, { seat: 0, amount: 20 });
    sit(game, { seat: 1, player: createPlayer() });
    buyIn(game, { seat: 1, amount: 20 });
    game.seats[0].stack = buttonStack;
    game.seats[1].stack = bigBlindStack;
    game.button = 0;
  }

  it("puts the player all-in when the big blind takes their whole stack", function () {
    seatHeadsUp({ buttonStack: 1000, bigBlindStack: 50 });

    setupPreflop(game);

    assert.equal(seatView(game, 1).stack, 0);
    assert.equal(seatView(game, 1).allIn, true);
  });

  it("puts the player all-in when the small blind takes their whole stack", function () {
    seatHeadsUp({ buttonStack: 25, bigBlindStack: 1000 });

    setupPreflop(game);

    assert.equal(seatView(game, 0).stack, 0);
    assert.equal(seatView(game, 0).allIn, true);
  });

  it("does not ask an all-in big blind to act after the small blind calls", function () {
    seatHeadsUp({ buttonStack: 1000, bigBlindStack: 50 });
    setupPreflop(game);

    call(game, { seat: 0 });

    assert.equal(
      spectatorView(game).hand.actingSeat,
      undefined,
      "the big blind has no chips left, so the board should run out",
    );
  });

  it("does not ask an all-in small blind to act", function () {
    seatHeadsUp({ buttonStack: 20, bigBlindStack: 1000 });

    setupPreflop(game);

    assert.equal(
      spectatorView(game).hand.actingSeat,
      undefined,
      "the small blind has no chips left and the big blind has nobody to bet against",
    );
  });

  it("runs the board out when the blinds leave nobody a decision", function (t) {
    seatHeadsUp({ buttonStack: 20, bigBlindStack: 1000 });
    Game.startHand(game);

    const boardSizes = [];
    runClock(t, game, 30, () =>
      boardSizes.push(spectatorView(game).board.cards.length),
    );

    assert.ok(
      boardSizes.includes(5),
      "the hand should collect the blinds and run out, not wait for a player",
    );
  });
});

describe("tournament blinds", function () {
  let game;

  beforeEach(function () {
    game = Game.createTournament();
    // Set up 4 players at seats 0, 1, 2, 4 (need 3+ active to avoid heads-up)
    sit(game, { seat: 0, player: createPlayer() });
    sit(game, { seat: 1, player: createPlayer() });
    sit(game, { seat: 2, player: createPlayer() });
    sit(game, { seat: 4, player: createPlayer() });
    game.button = 0;
  });

  it("should charge blinds to sitting out players in SB position", function () {
    // Seat 1 is sitting out (small blind position with button at 0)
    // With 3 active players (0, 2, 4), it's not heads-up
    game.seats[1].sittingOut = true;
    const stackBefore = game.seats[1].stack;

    drainGenerator(blinds(game));

    // Sitting out player should still be charged small blind
    assert.equal(
      seatView(game, 1).bet,
      spectatorView(game).blinds.small,
      "Sitting out player should post small blind",
    );
    assert.equal(
      seatView(game, 1).stack,
      stackBefore - spectatorView(game).blinds.small,
      "Stack should be reduced by small blind",
    );
  });

  it("should not auto-fold sitting out players immediately after posting blind", function () {
    game.seats[1].sittingOut = true;

    drainGenerator(blinds(game));

    assert.equal(
      seatView(game, 1).folded,
      false,
      "Sitting out player should be auto-folded only when action reaches them",
    );
  });

  it("should charge big blind to sitting out players", function () {
    // Seat 2 is sitting out (big blind position with button at 0, SB at 1)
    game.seats[2].sittingOut = true;
    const stackBefore = game.seats[2].stack;

    drainGenerator(blinds(game));

    assert.equal(
      seatView(game, 2).bet,
      spectatorView(game).blinds.big,
      "Sitting out player should post big blind",
    );
    assert.equal(
      seatView(game, 2).stack,
      stackBefore - spectatorView(game).blinds.big,
      "Stack should be reduced by big blind",
    );
    assert.equal(seatView(game, 2).folded, false);
  });

  it("should not skip sitting out player for blind position", function () {
    // All players active - button at 0, SB at 1, BB at 2
    drainGenerator(blinds(game));
    assert.equal(seatView(game, 1).bet, spectatorView(game).blinds.small);
    assert.equal(seatView(game, 2).bet, spectatorView(game).blinds.big);

    // Reset bets
    game.seats[1].bet = 0;
    game.seats[2].bet = 0;

    // Now sit out seat 1 - it should still be SB position
    game.seats[1].sittingOut = true;

    drainGenerator(blinds(game));

    // Seat 1 should still post SB even though sitting out
    assert.equal(
      seatView(game, 1).bet,
      spectatorView(game).blinds.small,
      "Sitting out seat should still be in blind position",
    );
    assert.equal(seatView(game, 2).bet, spectatorView(game).blinds.big);
  });

  it("should skip sitting out players with zero chips", function () {
    // Seat 1 sitting out with 0 chips should be skipped
    game.seats[1].sittingOut = true;
    game.seats[1].stack = 0;

    drainGenerator(blinds(game));

    // Seat 1 (0 chips) should be skipped, seat 2 becomes SB
    assert.equal(seatView(game, 1).bet, 0, "Zero stack player should not post");
    assert.equal(
      seatView(game, 2).bet,
      spectatorView(game).blinds.small,
      "Next player posts SB",
    );
    assert.equal(
      seatView(game, 4).bet,
      spectatorView(game).blinds.big,
      "Next player posts BB",
    );
  });

  it("should use heads-up rules when only 2 blind-eligible players remain", function () {
    // Sit out seats 1 and 2 and set their stacks to 0, leaving only 0 and 4
    // as blind-eligible players.
    game.seats[1].sittingOut = true;
    game.seats[1].stack = 0;
    game.seats[2].sittingOut = true;
    game.seats[2].stack = 0;

    drainGenerator(blinds(game));

    // Heads-up: button (seat 0) posts SB, seat 4 posts BB
    assert.equal(
      seatView(game, 0).bet,
      spectatorView(game).blinds.small,
      "Button posts SB in heads-up",
    );
    assert.equal(
      seatView(game, 4).bet,
      spectatorView(game).blinds.big,
      "Other player posts BB in heads-up",
    );
    assert.equal(
      seatView(game, 1).bet,
      0,
      "Sitting out player skipped in heads-up",
    );
    assert.equal(
      seatView(game, 2).bet,
      0,
      "Sitting out player skipped in heads-up",
    );
  });

  it("should charge heads-up blinds when one player is sitting out with chips", function () {
    game.seats[1].sittingOut = true;
    game.seats[1].stack = 0;
    game.seats[2].sittingOut = true;
    game.seats[2].stack = 0;
    game.seats[4].sittingOut = true;
    game.button = 0;

    const stackBefore = game.seats[4].stack;

    drainGenerator(blinds(game));

    assert.equal(seatView(game, 0).bet, spectatorView(game).blinds.small);
    assert.equal(seatView(game, 4).bet, spectatorView(game).blinds.big);
    assert.equal(
      seatView(game, 4).stack,
      stackBefore - spectatorView(game).blinds.big,
    );
  });

  it("should still charge blinds to sitting out players with chips when only 2 players are active", function () {
    // Active players: 0 and 2
    // Sitting out with chips: 1 and 4
    game.seats[1].sittingOut = true;
    game.seats[4].sittingOut = true;
    game.button = 0;

    const stackBefore = game.seats[1].stack;

    drainGenerator(blinds(game));

    assert.equal(
      seatView(game, 1).bet,
      spectatorView(game).blinds.small,
      "Sitting out player with chips should still post SB in tournaments",
    );
    assert.equal(
      seatView(game, 1).stack,
      stackBefore - spectatorView(game).blinds.small,
      "Sitting out player stack should be reduced by SB",
    );
    assert.equal(
      seatView(game, 2).bet,
      spectatorView(game).blinds.big,
      "Next blind-eligible player should post BB",
    );
  });

  it("should auto-fold sitting out blind posters when action reaches them", function () {
    game.seats[1].sittingOut = true;
    game.button = 0; // SB: seat 1 (sitting out), BB: seat 2

    Game.startHand(game);
    const recorder = HandHistory.getRecorder(game.id);

    assert.equal(
      seatView(game, 1).cards.length,
      2,
      "Blind poster should be dealt",
    );
    assert.ok(
      recorder.players.some((p) => p.id === seatView(game, 1).player.id),
      "Blind poster should be included in hand history players list",
    );
    assert.equal(
      seatView(game, 1).folded,
      false,
      "Should not fold before action reaches seat",
    );

    // Preflop acts: seat 4 then seat 0 then seat 1 (sitting out SB)
    call(game, { seat: 4 });
    Game.processGameFlow(game);
    fold(game, { seat: 0 });
    Game.processGameFlow(game);

    assert.equal(
      seatView(game, 1).folded,
      true,
      "Should auto-fold on action turn",
    );
  });

  it("opens preflop action after a big blind posted all-in", function () {
    game.seats[2].stack = spectatorView(game).blinds.small;

    Game.startHand(game);

    assert.equal(seatView(game, 2).allIn, true);
    assert.equal(spectatorView(game).hand.actingSeat, 4);
  });

  it("runs the board out when both heads-up blinds are all-in", function (t) {
    game.seats[1] = Seat.empty();
    game.seats[2] = Seat.empty();
    const { small, big } = spectatorView(game).blinds;
    game.seats[0].stack = small;
    game.seats[4].stack = big;

    Game.startHand(game);

    assert.equal(spectatorView(game).hand.actingSeat, undefined);
    let boardCards = 0;
    runClock(t, game, 10, () => {
      boardCards = Math.max(boardCards, spectatorView(game).board.cards.length);
    });
    assert.equal(boardCards, 5);
  });
});
