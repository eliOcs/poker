import { describe, it } from "node:test";
import assert from "node:assert";
import * as Actions from "../../../src/backend/poker/actions.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import playerView from "../../../src/backend/poker/player-view.js";
import { createBotTable } from "../../../src/backend/bot-table.js";

const LEARNER = { id: "learner1", name: "Alex" };

describe("bot table rules", () => {
  it("deals only while every seat plays", () => {
    const game = createBotTable(LEARNER);
    assert.strictEqual(Actions.canDealHand(game), true);

    /** @type {any} */ (game.seats[0]).sittingOut = true;

    assert.strictEqual(Actions.canDealHand(game), false);
  });

  it("preserves variable stacks between hands and auto-rebuys only busted seats", () => {
    const game = createBotTable(LEARNER);
    const stacks = [0, 2500, 10000, 17500, 9999, 100];
    game.seats.forEach((seat, index) => {
      /** @type {any} */ (seat).stack = stacks[index];
    });

    Actions.endHand(game);

    const view = playerView(game, LEARNER);
    assert.deepStrictEqual(
      view.seats.map((seat) => !seat.empty && [seat.stack, seat.sittingOut]),
      [
        [10000, false],
        [2500, false],
        [10000, false],
        [17500, false],
        [9999, false],
        [100, false],
      ],
    );
    const netBySeat = new Map(
      view.rankings.map((entry) => [entry.seatIndex, entry.netWinnings]),
    );
    assert.deepStrictEqual(
      [0, 1, 2, 3, 4, 5].map((index) => netBySeat.get(index)),
      [-10000, -7500, 0, 7500, -1, -9900],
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

  it("offers neither sharing nor leaving", () => {
    const game = createBotTable(LEARNER);
    delete game.countdown;
    // As when a disconnected learner is sat out
    /** @type {any} */ (game.seats[0]).sittingOut = true;

    const seat = playerView(game, LEARNER).seats[0];

    assert.deepStrictEqual(!seat.empty && seat.actions, [
      { action: "emote" },
      { action: "chat" },
      { action: "sitIn", cost: 0 },
    ]);
  });
});
