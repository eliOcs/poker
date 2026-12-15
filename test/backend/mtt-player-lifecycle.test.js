import * as Seat from "../../src/backend/poker/seat.js";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import {
  createMttContext,
  createUser,
  entrantView,
} from "./mtt-test-context.js";
import { seatView } from "./poker/test-helpers.js";
import { applyTournamentStateToTable } from "../../src/backend/mtt-table-state.js";

describe("mtt player lifecycle", () => {
  const ctx = createMttContext();
  beforeEach(() => ctx.setup());
  afterEach(() => ctx.teardown());

  it("logs the blinds at each table once the tournament level rises", () => {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
    });
    ctx.manager.registerPlayer(tournamentId, createUser("p2", "P2"));
    ctx.manager.startTournament(tournamentId, "owner");
    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const table = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(table);

    tournament.level = 2;
    applyTournamentStateToTable(tournament, table);
    applyTournamentStateToTable(tournament, table);

    assert.deepEqual(
      table.tableLog.filter((entry) => entry.kind === "blinds"),
      [
        {
          id: table.tableLog.length,
          kind: "blinds",
          level: 2,
          ...table.blinds,
        },
      ],
    );
  });

  it("orders simultaneous eliminations by seat and cleans up their seats", () => {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
      maxRebuys: 0,
    });
    for (const id of ["p2", "p3", "p4", "p5"]) {
      ctx.manager.registerPlayer(
        tournamentId,
        createUser(id, id.toUpperCase()),
      );
    }
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const table = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(table);

    const lowerSeatIndex = 1;
    const higherSeatIndex = 3;
    const lowerSeat =
      /** @type {import('../../src/backend/poker/seat.js').OccupiedSeat} */ (
        table.seats[lowerSeatIndex]
      );
    const higherSeat =
      /** @type {import('../../src/backend/poker/seat.js').OccupiedSeat} */ (
        table.seats[higherSeatIndex]
      );
    lowerSeat.stack = 0;
    Seat.sitOut(lowerSeat);
    higherSeat.stack = 0;
    Seat.sitOut(higherSeat);

    ctx.manager.handleHandFinalized(table);

    assert.deepEqual(
      [
        entrantView(ctx.manager, tournamentId, lowerSeat.player.id)
          .finishPosition,
        entrantView(ctx.manager, tournamentId, higherSeat.player.id)
          .finishPosition,
      ],
      [5, 4],
    );
    for (const seat of [lowerSeat, higherSeat]) {
      const entrant = entrantView(ctx.manager, tournamentId, seat.player.id);
      assert.equal(entrant.status, "eliminated");
      assert.equal(entrant.stack, 0);
      assert.equal(entrant.tableId, undefined);
      assert.equal(entrant.seatIndex, undefined);
    }
    assert.equal(seatView(table, lowerSeatIndex).empty, true);
    assert.equal(seatView(table, higherSeatIndex).empty, true);
    assert.deepEqual(
      table.tableLog
        .filter((entry) => entry.kind === "place")
        .map(({ seat, place }) => [seat, place]),
      [
        [lowerSeatIndex, 5],
        [higherSeatIndex, 4],
      ],
    );
  });

  it("keeps a chip-positive sitting-out player active and synchronized", () => {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
    });
    for (const id of ["p2", "p3", "p4"]) {
      ctx.manager.registerPlayer(
        tournamentId,
        createUser(id, id.toUpperCase()),
      );
    }
    ctx.manager.startTournament(tournamentId, "owner");

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    const table = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(table);
    const sittingOutSeat =
      /** @type {import('../../src/backend/poker/seat.js').OccupiedSeat} */ (
        table.seats[1]
      );
    Seat.sitOut(sittingOutSeat);
    sittingOutSeat.stack = 7_500;

    ctx.manager.handleHandFinalized(table);

    const sittingOutEntrant = entrantView(
      ctx.manager,
      tournamentId,
      sittingOutSeat.player.id,
    );
    assert.equal(sittingOutEntrant.status, "seated");
    assert.equal(sittingOutEntrant.stack, 7_500);
    assert.equal(sittingOutEntrant.tableId, table.id);
    assert.equal(sittingOutEntrant.seatIndex, 1);
    assert.equal(sittingOutEntrant.finishPosition, undefined);
    assert.equal(seatView(table, 1).player.id, sittingOutSeat.player.id);
  });
});
