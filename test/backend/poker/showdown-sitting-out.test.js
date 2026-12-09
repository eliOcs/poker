import { describe, it } from "node:test";
import assert from "node:assert";
import * as Seat from "../../../src/backend/poker/seat.js";
import * as Showdown from "../../../src/backend/poker/showdown.js";
import { createTestGame, seatView } from "./test-helpers.js";

describe("showdown with a sitting-out player", () => {
  it("lets a sitting-out player all-in from the blind win every pot they are in", () => {
    const game = createTestGame();
    game.seats[0] = {
      ...Seat.occupied({ id: "p1" }, 0),
      cards: ["Kc", "Kd"],
      totalInvested: 3000,
      betting: "all-in",
    };
    game.seats[2] = {
      ...Seat.occupied({ id: "p2" }, 0),
      cards: ["2c", "3d"],
      totalInvested: 2600,
      betting: "all-in",
    };
    game.seats[4] = {
      ...Seat.occupied({ id: "p3" }, 0, true),
      cards: ["As", "Ah"],
      totalInvested: 5000,
      betting: "all-in",
    };
    game.board.cards = ["7c", "8d", "9h", "4h", "Jh"];

    Showdown.runShowdown(game);

    assert.deepEqual(
      [0, 2, 4].map((seat) => seatView(game, seat).stack),
      [0, 0, 10600],
    );
  });
});
