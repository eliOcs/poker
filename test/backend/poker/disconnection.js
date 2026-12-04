import { describe, it, beforeEach } from "node:test";
import assert from "node:assert";
import playerView from "../../../src/backend/poker/player-view.js";
import * as Game from "../../../src/backend/poker/game.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import * as TournamentSummary from "../../../src/backend/poker/tournament-summary.js";
import {
  createHeadsUpGame,
  seatView,
  spectatorView,
  ticksUntilNextHandIsDue,
} from "./test-helpers.js";

describe("disconnection handling", () => {
  let game;

  beforeEach(() => {
    game = createHeadsUpGame();
  });

  describe("seat disconnected property", () => {
    it("should initialize disconnected as false", () => {
      assert.equal(seatView(game, 0).disconnected, false);
      assert.equal(seatView(game, 2).disconnected, false);
    });

    it("should be able to mark seat as disconnected", () => {
      game.seats[0].disconnected = true;
      assert.equal(seatView(game, 0).disconnected, true);
      assert.equal(seatView(game, 2).disconnected, false);
    });
  });

  describe("player view includes disconnected", () => {
    it("should include disconnected=false for connected player", () => {
      const view = playerView(game, { id: "player1" });
      assert.equal(view.seats[0].disconnected, false);
    });

    it("should include disconnected=true for disconnected player", () => {
      game.seats[0].disconnected = true;
      const view = playerView(game, { id: "player1" });
      assert.equal(view.seats[0].disconnected, true);
    });

    it("should show disconnected status to other players", () => {
      game.seats[0].disconnected = true;
      const view = playerView(game, { id: "player2" });
      assert.equal(view.seats[0].disconnected, true);
    });

    it("should show reconnected status to other players", () => {
      // Player disconnects
      game.seats[0].disconnected = true;
      let view = playerView(game, { id: "player2" });
      assert.equal(view.seats[0].disconnected, true);

      // Player reconnects
      game.seats[0].disconnected = false;
      view = playerView(game, { id: "player2" });
      assert.equal(view.seats[0].disconnected, false);
    });
  });

  describe("auto sit-out at end of hand", () => {
    it("should sit out disconnected players", () => {
      game.seats[0].disconnected = true;
      game.seats[2].disconnected = false;

      Game.sitOutDisconnectedPlayers(game);

      assert.equal(seatView(game, 0).sittingOut, true);
      assert.equal(seatView(game, 2).sittingOut, false);
    });

    it("should not change already sitting out players", () => {
      game.seats[0].disconnected = true;
      game.seats[0].sittingOut = true;

      Game.sitOutDisconnectedPlayers(game);

      assert.equal(seatView(game, 0).sittingOut, true);
    });

    it("should not affect connected players", () => {
      game.seats[0].disconnected = false;
      game.seats[2].disconnected = false;

      Game.sitOutDisconnectedPlayers(game);

      assert.equal(seatView(game, 0).sittingOut, false);
      assert.equal(seatView(game, 2).sittingOut, false);
    });

    it("should sit out disconnected MTT players", () => {
      const mttGame = Game.createMttTable({
        tournamentId: "mtt-1",
        tableName: "Table 1",
        startTime: "2026-05-22T20:00:00.000Z",
      });
      mttGame.seats[0] = Seat.occupied({ id: "player1" }, 1000);
      mttGame.seats[1] = Seat.occupied({ id: "player2" }, 1000);
      mttGame.seats[0].disconnected = true;

      Game.sitOutDisconnectedPlayers(mttGame);

      assert.equal(seatView(mttGame, 0).sittingOut, true);
      assert.equal(seatView(mttGame, 1).sittingOut, false);
    });

    it("should not finish a tournament while a sitting out player still has chips", () => {
      const tournamentGame = Game.createTournament();
      tournamentGame.seats[0] = Seat.occupied({ id: "player1" }, 1000);
      tournamentGame.seats[1] = Seat.occupied({ id: "player2" }, 1000, true);

      Game.autoStartNextHand(tournamentGame);

      assert.equal(spectatorView(tournamentGame).tournament.winner, null);
      assert.equal(ticksUntilNextHandIsDue(tournamentGame), 5);
    });

    it("should name the last player with chips the winner even if they just disconnected", () => {
      const tournamentGame = Game.createTournament();
      tournamentGame.seats[0] = Seat.occupied({ id: "player1" }, 0);
      tournamentGame.seats[1] = Seat.occupied({ id: "player2" }, 2000);
      tournamentGame.seats[1].disconnected = true;
      tournamentGame.tournament.startTime = "2026-01-01T10:00:00.000Z";
      TournamentSummary.startTournament(tournamentGame);

      Game.autoStartNextHand(tournamentGame);

      assert.equal(spectatorView(tournamentGame).tournament.winner, 1);
    });
  });
});
