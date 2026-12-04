import { describe, it } from "node:test";
import assert from "node:assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import { createHeadsUpGame, seatView, spectatorView } from "./test-helpers.js";

function createMttTable() {
  return Game.createMttTable({
    tournamentId: "t1",
    tableName: "Table 1",
    startTime: undefined,
  });
}

function createSitAndGoWithTwoPlayers() {
  const game = Game.createTournament();
  Actions.sit(game, { seat: 0, player: { id: "player1" } });
  Actions.sit(game, { seat: 1, player: { id: "player2" } });
  return game;
}

describe("start", () => {
  it("counts down to the first hand", () => {
    const game = createHeadsUpGame();

    Actions.start(game);

    assert.equal(spectatorView(game).countdown, 5);
  });

  it("is refused at a tournament table, whose flow the tournament runs", () => {
    assert.throws(
      () => Actions.start(createMttTable()),
      /table flow is managed by the tournament/,
    );
  });

  it("is refused while a hand is in progress", () => {
    const game = createHeadsUpGame();
    game.hand.phase = "flop";

    assert.throws(() => Actions.start(game), /hand already in progress/);
  });

  it("is refused once the countdown runs", () => {
    const game = createHeadsUpGame();
    Actions.start(game);

    assert.throws(() => Actions.start(game), /countdown already started/);
  });

  it("is refused with fewer than two players holding chips", () => {
    const game = createHeadsUpGame();
    game.seats[2].stack = 0;

    assert.throws(
      () => Actions.start(game),
      /need at least 2 players with chips/,
    );
  });

  it("is refused during a tournament break", () => {
    const game = createSitAndGoWithTwoPlayers();
    game.tournament.onBreak = true;

    assert.throws(() => Actions.start(game), /cannot start during break/);
  });
});

describe("table entry", () => {
  const player = { id: "newcomer" };

  it("refuses a seat that is not at the table", () => {
    const game = Game.create({ seats: 6 });

    for (const seat of [-1, 6, 1.5]) {
      assert.throws(() => Actions.sit(game, { seat, player }), /invalid seat/);
    }
  });

  it("refuses sitting at a tournament table, whose seating the tournament runs", () => {
    assert.throws(
      () => Actions.sit(createMttTable(), { seat: 0, player }),
      /table seating is managed by the tournament/,
    );
  });

  it("deals a Sit & Go player who joins during a hand into the next one", () => {
    const game = createSitAndGoWithTwoPlayers();
    Game.startHand(game);

    Actions.sit(game, { seat: 2, player });

    assert.equal(seatView(game, 2).folded, true);
    while (spectatorView(game).hand.actingSeat !== undefined) {
      const acting = spectatorView(game).hand.actingSeat;
      assert.notEqual(acting, 2);
      Actions.fold(game, { seat: acting });
    }
    Actions.endHand(game);
    Game.startHand(game);
    assert.equal(seatView(game, 2).folded, false);
    assert.equal(seatView(game, 2).cards.length, 2);
  });

  it("refuses sitting at a finished Sit & Go", () => {
    const game = createSitAndGoWithTwoPlayers();
    game.tournament.winner = 0;

    assert.throws(
      () => Actions.sit(game, { seat: 2, player }),
      /tournament is finished/,
    );
  });

  it("refuses buying in at a tournament", () => {
    const game = createSitAndGoWithTwoPlayers();
    game.tournament.active = true;

    assert.throws(
      () => Actions.buyIn(game, { seat: 0, amount: 100 }),
      /buy-in not allowed in tournaments/,
    );
  });

  it("refuses buying in for an empty seat", () => {
    const game = createHeadsUpGame();

    assert.throws(
      () => Actions.buyIn(game, { seat: 1, amount: 100 }),
      /seat is empty/,
    );
  });

  it("refuses leaving a tournament table, whose seating the tournament runs", () => {
    const game = createMttTable();
    game.seats[0] = Seat.occupied({ id: "player1" }, 1000);

    assert.throws(
      () => Actions.leave(game, { seat: 0 }),
      /table seating is managed by the tournament/,
    );
  });
});
