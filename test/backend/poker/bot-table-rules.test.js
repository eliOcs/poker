import { describe, it } from "node:test";
import assert from "node:assert";
import * as Actions from "../../../src/backend/poker/actions.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import playerView from "../../../src/backend/poker/player-view.js";
import { createBotTable } from "../../../src/backend/bot-table.js";
import { seatIndex } from "../../../src/backend/poker/seat-index.js";

const LEARNER = { id: "learner1", name: "Alex" };

describe("bot table rules", () => {
  it("deals only while every seat plays", () => {
    const game = createBotTable(LEARNER);
    assert.strictEqual(Actions.canDealHand(game), true);

    /** @type {any} */ (game.seats[0]).sittingOut = true;

    assert.strictEqual(Actions.canDealHand(game), false);
  });

  it("preserves variable stacks between hands and tops up stacks below 20 BB to 100 BB", () => {
    const game = createBotTable(LEARNER);
    const stacks = [0, 2000, 10000, 17500, 1999, 100];
    game.seats.forEach((seat, index) => {
      /** @type {any} */ (seat).stack = stacks[index];
    });

    Actions.endHand(game);

    const view = playerView(game, LEARNER);
    assert.deepStrictEqual(
      view.seats.map((seat) => !seat.empty && [seat.stack, seat.sittingOut]),
      [
        [10000, false],
        [2000, false],
        [10000, false],
        [17500, false],
        [10000, false],
        [10000, false],
      ],
    );
    const netBySeat = new Map(
      view.rankings.map((entry) => [entry.seatIndex, entry.netWinnings]),
    );
    assert.deepStrictEqual(
      [0, 1, 2, 3, 4, 5].map((index) => netBySeat.get(index)),
      [-10000, -8000, 0, 7500, -8001, -9900],
    );
  });

  it("lets nobody else sit, and the learner neither sit out nor give up the seat", () => {
    const game = createBotTable(LEARNER);
    game.seats[5] = Seat.empty();

    assert.throws(
      () => Actions.sit(game, { seat: 5, player: { id: "other", name: "Bo" } }),
      /bot tables are private/,
    );
    assert.throws(
      () => Actions.sitOut(game, { seat: 0 }),
      /no clock to sit out from/,
    );
    // Leaving ends the whole table (see the bot routes), never just the seat.
    /** @type {any} */ (game.seats[0]).sittingOut = true;
    assert.throws(
      () => Actions.leave(game, { seat: 0 }),
      /cannot leave a bot table/,
    );
  });

  it("offers neither sharing, leaving nor chatting", () => {
    const game = createBotTable(LEARNER);
    delete game.countdown;
    // As when a disconnected learner is sat out
    /** @type {any} */ (game.seats[0]).sittingOut = true;

    const seat = playerView(game, LEARNER).seats[0];

    assert.deepStrictEqual(!seat.empty && seat.actions, [
      { action: "sitIn", cost: 0 },
    ]);
  });

  it("shows the learner the odds of each final hand, and only for their own cards", () => {
    const game = createBotTable(LEARNER);
    occupiedSeat(game, seatIndex(0)).cards = ["As", "Ks"];
    occupiedSeat(game, seatIndex(1)).cards = ["Qh", "Qd"];
    game.board.cards = ["Qs", "7d", "2s"];

    const [learnerSeat, botSeat] = playerView(game, LEARNER).seats;

    assert.ok(learnerSeat && !learnerSeat.empty && learnerSeat.isCurrentPlayer);
    assert.ok(learnerSeat.riverOdds?.flush);
    assert.ok(botSeat && !botSeat.empty && !("riverOdds" in botSeat));
  });

  it("stops showing the odds once the learner folds", () => {
    const game = createBotTable(LEARNER);
    const learner = occupiedSeat(game, seatIndex(0));
    learner.cards = ["As", "Ks"];
    learner.betting = "folded";

    const seat = playerView(game, LEARNER).seats[0];

    assert.ok(seat && !seat.empty && seat.isCurrentPlayer);
    assert.strictEqual(seat.riverOdds, undefined);
  });
});

/**
 * @param {import('../../../src/backend/poker/game.js').Game} game
 * @param {import("../../../src/backend/poker/seat-index.js").SeatIndex} index
 */
function occupiedSeat(game, index) {
  const seat = game.seats[index];
  assert.ok(seat && !seat.empty);
  return seat;
}
