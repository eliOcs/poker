import { describe, it, beforeEach } from "node:test";
import assert from "node:assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import {
  createGameWithPlayers,
  drainGenerator,
  seatView,
  spectatorView,
} from "./test-helpers.js";

/**
 * @param {import('../../../src/backend/poker/game.js').Game} game
 * @param {number} seatIndex
 */
function sitInCost(game, seatIndex) {
  const sitIn = seatView(game, seatIndex).actions.find(
    (action) => action.action === "sitIn",
  );
  if (!sitIn) throw new Error(`Seat ${seatIndex} is not offered a sit-in`);
  return sitIn.cost;
}

describe("sit out", () => {
  let game;

  beforeEach(() => {
    game = createGameWithPlayers();
    game.hand.phase = "waiting";
  });

  describe("sitOut action", () => {
    it("should set sittingOut to true", () => {
      Actions.sitOut(game, { seat: 0 });
      assert.equal(seatView(game, 0).sittingOut, true);
    });

    it("should throw if seat is empty", () => {
      assert.throws(() => Actions.sitOut(game, { seat: 1 }), /seat is empty/);
    });

    it("should set pendingSitOut when hand is in progress and not folded", () => {
      game.hand.phase = "preflop";
      Actions.sitOut(game, { seat: 0 });
      assert.equal(seatView(game, 0).pendingSitOut, true);
      assert.equal(seatView(game, 0).sittingOut, false);
    });

    it("should throw if already pending sit out", () => {
      game.hand.phase = "preflop";
      game.seats[0].presence = { kind: "sitting-out-after-hand" };
      assert.throws(
        () => Actions.sitOut(game, { seat: 0 }),
        /already pending sit out/,
      );
    });

    it("should allow sit out when folded during active hand", () => {
      game.hand.phase = "preflop";
      game.seats[0].betting = "folded";
      Actions.sitOut(game, { seat: 0 });
      assert.equal(seatView(game, 0).sittingOut, true);
    });

    it("should throw if already sitting out", () => {
      Seat.sitOut(game.seats[0]);
      assert.throws(
        () => Actions.sitOut(game, { seat: 0 }),
        /already sitting out/,
      );
    });
  });

  describe("cancelSitOut action", () => {
    it("should clear pendingSitOut", () => {
      game.seats[0].presence = { kind: "sitting-out-after-hand" };
      Actions.cancelSitOut(game, { seat: 0 });
      assert.equal(seatView(game, 0).pendingSitOut, false);
    });

    it("should throw if seat is empty", () => {
      assert.throws(
        () => Actions.cancelSitOut(game, { seat: 1 }),
        /seat is empty/,
      );
    });

    it("should throw if no pending sit out", () => {
      assert.throws(
        () => Actions.cancelSitOut(game, { seat: 0 }),
        /no pending sit out to cancel/,
      );
    });
  });

  describe("endHand applies pending sit-outs", () => {
    it("should convert pendingSitOut to sittingOut at end of hand", () => {
      game.seats[0].presence = { kind: "sitting-out-after-hand" };
      Actions.endHand(game);
      assert.equal(seatView(game, 0).sittingOut, true);
      assert.equal(seatView(game, 0).pendingSitOut, false);
    });

    it("should not affect seats without pendingSitOut", () => {
      Actions.endHand(game);
      assert.equal(seatView(game, 0).sittingOut, false);
      assert.equal(seatView(game, 0).pendingSitOut, false);
    });
  });

  describe("sitIn action", () => {
    beforeEach(() => {
      Seat.sitOut(game.seats[0]);
    });

    it("should set sittingOut to false", () => {
      Actions.sitIn(game, { seat: 0 });
      assert.equal(seatView(game, 0).sittingOut, false);
    });

    it("should throw if seat is empty", () => {
      assert.throws(() => Actions.sitIn(game, { seat: 1 }), /seat is empty/);
    });

    it("should allow sit in during a hand", () => {
      game.hand.phase = "preflop";
      Actions.sitIn(game, { seat: 0 });
      assert.equal(seatView(game, 0).sittingOut, false);
    });

    it("should mark as folded when sitting in during active hand", () => {
      game.hand.phase = "preflop";
      Actions.sitIn(game, { seat: 0 });
      assert.equal(seatView(game, 0).folded, true);
    });

    it("should not mark as folded when sitting in during waiting phase", () => {
      Actions.sitIn(game, { seat: 0 });
      assert.equal(seatView(game, 0).folded, false);
    });

    it("does not post the missed big blind when sitting in during a hand", () => {
      game.hand.phase = "flop";
      game.seats[0].presence = { kind: "sitting-out", missedBigBlind: true };
      const stackBefore = game.seats[0].stack;

      Actions.sitIn(game, { seat: 0 });

      assert.equal(seatView(game, 0).sittingOut, false);
      assert.equal(seatView(game, 0).stack, stackBefore);
    });

    it("charges no big blind later to a player who sat back in during a hand", () => {
      const game = createGameWithPlayers();
      Actions.sitOut(game, { seat: 4 });
      Actions.startHand(game);
      Actions.sitIn(game, { seat: 4 });
      Actions.endHand(game);
      Actions.startHand(game);
      Actions.endHand(game);
      const stack = seatView(game, 4).stack;

      Actions.sitOut(game, { seat: 4 });
      Actions.sitIn(game, { seat: 4 });

      assert.equal(seatView(game, 4).stack, stack);
    });

    it("should throw if not sitting out", () => {
      game.seats[0].presence = { kind: "playing" };
      assert.throws(() => Actions.sitIn(game, { seat: 0 }), /not sitting out/);
    });

    it("refuses a player without chips, who would be dealt in with nothing to play for", () => {
      game.seats[0].stack = 0;
      assert.throws(
        () => Actions.sitIn(game, { seat: 0 }),
        /need chips to sit in/,
      );
    });

    it("should throw after a sitngo has finished", () => {
      const tournamentGame = Game.createTournament();
      tournamentGame.seats[0] = Seat.occupied({ id: "player1" }, 1000, true);
      tournamentGame.tournament.winner = 0;

      assert.throws(
        () => Actions.sitIn(tournamentGame, { seat: 0 }),
        /tournament is finished/,
      );
    });

    it("should post big blind if missedBigBlind is true", () => {
      game.seats[0].presence = { kind: "sitting-out", missedBigBlind: true };
      const stackBefore = game.seats[0].stack;

      Actions.sitIn(game, { seat: 0 });

      assert.equal(
        seatView(game, 0).stack,
        stackBefore - spectatorView(game).blinds.big,
      );
      assert.equal(seatView(game, 0).bet, spectatorView(game).blinds.big);
    });

    it("should go all-in if not enough chips to post big blind", () => {
      game.seats[0].presence = { kind: "sitting-out", missedBigBlind: true };
      game.seats[0].stack = 25; // Less than big blind of 50

      Actions.sitIn(game, { seat: 0 });

      // Player goes all-in with what they have
      assert.equal(seatView(game, 0).stack, 0);
      assert.equal(seatView(game, 0).bet, 25);
      assert.equal(seatView(game, 0).sittingOut, false);
    });

    it("should not post big blind if missedBigBlind is false", () => {
      game.seats[0].presence = { kind: "sitting-out", missedBigBlind: false };
      const stackBefore = game.seats[0].stack;

      Actions.sitIn(game, { seat: 0 });

      assert.equal(seatView(game, 0).stack, stackBefore);
      assert.equal(seatView(game, 0).bet, 0);
    });
  });

  describe("countPlayersWithChips", () => {
    it("should not count sitting out players", () => {
      assert.equal(Actions.countPlayersWithChips(game), 3);

      Seat.sitOut(game.seats[0]);
      assert.equal(Actions.countPlayersWithChips(game), 2);
    });

    it("should not count players with no chips", () => {
      game.seats[0].stack = 0;
      assert.equal(Actions.countPlayersWithChips(game), 2);
    });

    it("should count sitting out players as alive while they have chips", () => {
      Seat.sitOut(game.seats[0]);

      assert.equal(Actions.countAlivePlayersWithChips(game), 3);
    });
  });

  describe("moveButton", () => {
    it("should skip sitting out players", () => {
      game.button = 0;
      Seat.sitOut(game.seats[2]);

      Actions.moveButton(game);

      assert.equal(spectatorView(game).button, 4);
    });

    it("should skip empty seats", () => {
      game.button = 0;

      Actions.moveButton(game);

      assert.equal(spectatorView(game).button, 2);
    });

    it("stays put while every player is sitting out", () => {
      game.button = 2;
      for (const seat of game.seats) {
        if (!seat.empty) Seat.sitOut(seat);
      }

      Actions.moveButton(game);

      assert.equal(spectatorView(game).button, 2);
    });
  });

  describe("dealPreflop", () => {
    beforeEach(() => {
      game.hand.phase = "preflop";
      game.deck = Game.create().deck;
    });

    it("should not deal to sitting out players", () => {
      Seat.sitOut(game.seats[0]);

      // Run the generator to completion
      drainGenerator(Actions.dealPreflop(game));

      // Sitting out player should have no cards
      assert.deepEqual(seatView(game, 0).cards, []);
      // Other players should have 2 cards each
      assert.equal(seatView(game, 2).cards.length, 2);
      assert.equal(seatView(game, 4).cards.length, 2);
    });
  });

  describe("resetForNewHand", () => {
    it("charges a cash player sitting out through a hand the big blind to sit in", () => {
      Actions.sitOut(game, { seat: 0 });

      Actions.startHand(game);

      assert.equal(sitInCost(game, 0), spectatorView(game).blinds.big);
    });

    it("still charges the big blind to sit in once that hand is over", () => {
      Actions.sitOut(game, { seat: 0 });
      Actions.startHand(game);

      Actions.endHand(game);

      assert.equal(sitInCost(game, 0), spectatorView(game).blinds.big);
    });

    it("does not charge a player dealt into the hand to sit in later", () => {
      game.seats[0].presence = { kind: "playing" };

      Seat.resetForNewHand(game.seats[0]);
      Seat.sitOut(game.seats[0]);

      assert.equal(sitInCost(game, 0), 0);
    });
  });

  describe("isActive", () => {
    it("should return false for sitting out players", () => {
      assert.equal(Seat.isActive(game.seats[0]), true);

      Seat.sitOut(game.seats[0]);
      assert.equal(Seat.isActive(game.seats[0]), false);
    });

    it("should return false for folded players", () => {
      game.seats[0].betting = "folded";
      assert.equal(Seat.isActive(game.seats[0]), false);
    });

    it("should return false for empty seats", () => {
      assert.equal(Seat.isActive(game.seats[1]), false);
    });
  });

  describe("auto sit-out on zero stack", () => {
    it("should automatically sit out player with 0 stack at end of hand", () => {
      // Player loses all-in and has 0 stack
      game.seats[0].stack = 0;

      Actions.endHand(game);

      assert.equal(
        seatView(game, 0).sittingOut,
        true,
        "Player with 0 stack should be sat out automatically",
      );
    });

    it("should not sit out player with chips remaining", () => {
      game.seats[0].stack = 500;

      Actions.endHand(game);

      assert.equal(seatView(game, 0).sittingOut, false);
    });
  });

  describe("leave action", () => {
    beforeEach(() => {
      Seat.sitOut(game.seats[0]);
    });

    it("should make seat empty when leaving", () => {
      Actions.leave(game, { seat: 0 });

      assert.equal(seatView(game, 0).empty, true);
    });

    it("should throw if seat is already empty", () => {
      assert.throws(() => Actions.leave(game, { seat: 1 }), /seat is empty/);
    });

    it("should throw if not sitting out", () => {
      game.seats[2].presence = { kind: "playing" };

      assert.throws(
        () => Actions.leave(game, { seat: 2 }),
        /must be sitting out to leave/,
      );
    });

    it("should allow player to sit again at any empty seat after leaving", () => {
      const player1 = game.seats[0].player;

      Actions.leave(game, { seat: 0 });

      // Player should be able to sit at any empty seat
      Actions.sit(game, { seat: 0, player: player1 });
      assert.equal(seatView(game, 0).empty, false);
      assert.deepEqual(seatView(game, 0).player, player1);
    });
  });

  describe("leave action in tournaments", () => {
    let tournamentGame;

    beforeEach(() => {
      tournamentGame = Game.createTournament();
      tournamentGame.seats[0] = Seat.occupied({ id: "player1" }, 1000);
      tournamentGame.seats[2] = Seat.occupied({ id: "player2" }, 1000);
      tournamentGame.seats[4] = Seat.occupied({ id: "player3" }, 1000);
      tournamentGame.hand.phase = "waiting";
    });

    it("should allow leaving before tournament starts", () => {
      assert.equal(spectatorView(tournamentGame).handNumber, 0);

      Seat.sitOut(tournamentGame.seats[0]);
      Actions.leave(tournamentGame, { seat: 0 });

      assert.equal(seatView(tournamentGame, 0).empty, true);
    });

    it("should throw when leaving during an active tournament", () => {
      tournamentGame.handNumber = 5;
      Seat.sitOut(tournamentGame.seats[0]);

      assert.throws(
        () => Actions.leave(tournamentGame, { seat: 0 }),
        /cannot leave during a tournament/,
      );
    });
  });
});
