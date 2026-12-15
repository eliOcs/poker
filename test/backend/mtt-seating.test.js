import { describe, it } from "node:test";
import assert from "node:assert";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import {
  getRemainingEntrants,
  getSeatedContenders,
  getWaitingEntrants,
  movePlayer,
  seatEntrantAtTable,
} from "../../src/backend/mtt-seating.js";
import { seatView } from "./poker/test-helpers.js";

describe("mtt entrant populations", () => {
  it("names waiting, seated, and remaining entrant populations explicitly", () => {
    const game = PokerGame.create();
    game.seats[0] = Seat.occupied({ id: "seated" }, 100);
    game.seats[1] = Seat.occupied({ id: "busted" }, 0);
    const entrants = [
      createEntrant("waiting-later", "registered", 4),
      createEntrant("eliminated", "eliminated", 1),
      createEntrant("seated", "seated", 2, game.id, 0),
      createEntrant("busted", "seated", 3, game.id, 1),
      createEntrant("waiting-first", "registered", 0),
      createEntrant("winner", "winner", 5),
    ];
    const tournament = {
      entrants: new Map(entrants.map((entrant) => [entrant.playerId, entrant])),
    };
    const games = new Map([[game.id, game]]);

    assert.deepEqual(
      getWaitingEntrants(tournament).map((entrant) => entrant.playerId),
      ["waiting-first", "waiting-later"],
    );
    assert.deepEqual(
      getSeatedContenders(tournament, games).map((entrant) => entrant.playerId),
      ["seated"],
    );
    assert.deepEqual(
      getRemainingEntrants(tournament, games).map(
        (entrant) => entrant.playerId,
      ),
      ["waiting-first", "seated", "waiting-later", "winner"],
    );
  });

  it("keeps a player's avatar when seating and moving them, and logs the move at both tables", () => {
    const from = PokerGame.create({ seats: 2 });
    const to = PokerGame.create({ seats: 2 });
    to.tableName = "Table 2";
    const entrant = {
      ...createEntrant("p1", "registered", 0),
      avatarRevision: "rev1",
    };
    const tournament = { id: "mtt1", entrants: new Map([["p1", entrant]]) };

    seatEntrantAtTable(from, entrant, 1);
    movePlayer(tournament, from, 1, to);

    assert.equal(seatView(to, 0).player?.avatarRevision, "rev1");
    assert.equal(seatView(from, 1).empty, true);
    assert.deepEqual(
      [from.tableLog.at(-1), to.tableLog.at(-1)].map(
        ({ kind, seat, tableName, change }) => ({
          kind,
          seat,
          tableName,
          change,
        }),
      ),
      [
        { kind: "move", seat: 1, tableName: "Table 2", change: undefined },
        { kind: "seat", seat: 0, tableName: undefined, change: "join" },
      ],
    );
  });
});

/**
 * @param {string} playerId
 * @param {import("../../src/backend/mtt.js").EntrantStatus} status
 * @param {number} registrationOrder
 * @param {string} [tableId]
 * @param {number} [seatIndex]
 * @returns {import("../../src/backend/mtt.js").TournamentEntrant}
 */
function createEntrant(
  playerId,
  status,
  registrationOrder,
  tableId,
  seatIndex,
) {
  return {
    playerId,
    state: { status, tableId, seatIndex },
    stack: status === "seated" ? 100 : 0,
    handsPlayed: 0,
    rebuysUsed: 0,
    registrationOrder,
  };
}
