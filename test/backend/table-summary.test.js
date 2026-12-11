import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { summarizeTable } from "../../src/backend/table-summary.js";
import { getTableMeta } from "../../src/shared/page-meta.js";

/**
 * @param {import("../../src/backend/poker/game.js").Game} game
 * @param {(string | undefined)[]} names
 */
function seat(game, names) {
  names.forEach((name, index) => {
    game.seats[index] = Seat.occupied({ id: `p${index}`, name }, 1000);
  });
  return game;
}

/** @param {import("../../src/backend/poker/game.js").Game} game */
function describeTable(game) {
  return getTableMeta(
    summarizeTable(
      /** @type {import("../../src/backend/poker/game.js").CashGame} */ (game),
    ),
  ).description;
}

describe("table summary", () => {
  it("invites players to an empty table, and watchers to a full one", () => {
    const empty = PokerGame.create({ kind: "cash", seats: 2 });
    const full = seat(PokerGame.create({ kind: "cash", seats: 2 }), [
      "Alice",
      undefined,
    ]);

    assert.match(describeTable(empty), /2-max\. Every seat is open\. Take/);
    assert.match(
      describeTable(full),
      /Alice and Seat 2 are playing, every seat taken\.$/,
    );
  });

  it("counts the players left while a Sit & Go plays, then names its winner", () => {
    const sitAndGo = seat(PokerGame.createTournament({ seats: 3 }), [
      "Alice",
      "Bob",
      "Carol",
    ]);
    const tournament =
      /** @type {import("../../src/backend/poker/game.js").SitAndGoTournamentState} */ (
        sitAndGo.tournament
      );
    tournament.startTime = "2026-12-11T20:00:00.000Z";
    const carol =
      /** @type {import("../../src/backend/poker/seat.js").OccupiedSeat} */ (
        sitAndGo.seats[2]
      );
    carol.bustedPosition = 3;
    const playing = describeTable(sitAndGo);
    tournament.winner = 1;
    const finished = describeTable(sitAndGo);

    assert.match(playing, /Playing now: 2 of 3 players left\.$/);
    assert.match(finished, /Bob won against 2 players\.$/);
  });
});
