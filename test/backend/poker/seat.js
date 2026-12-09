import { describe, it } from "node:test";
import assert from "assert";
import * as Game from "../../../src/backend/poker/game.js";
import * as User from "../../../src/backend/user.js";
import * as Player from "../../../src/backend/poker/player.js";
import { sit } from "../../../src/backend/poker/actions.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import { seatIndex } from "../../../src/backend/poker/seat-index.js";
import { seatView } from "./test-helpers.js";

describe("sit", function () {
  it("player occupies seat inmediately when no hand is ongoing", function () {
    const g = Game.create();
    const p = Player.fromUser(User.create());
    sit(g, { seat: 0, player: p });
    assert.deepEqual(seatView(g, 0).player, p);
  });

  it("error if seat is already occupied", async function () {
    const g = Game.create();
    const p1 = Player.fromUser(User.create());
    sit(g, { seat: 0, player: p1 });
    const p2 = Player.fromUser(User.create());
    assert.throws(
      () => sit(g, { seat: 0, player: p2 }),
      /seat is already occupied/,
    );
  });

  it("refuses a player who is already seated, so nobody leaves a hand by moving", function () {
    const g = Game.create();
    const p = Player.fromUser(User.create());
    sit(g, { seat: 0, player: p });
    assert.throws(
      () => sit(g, { seat: 1, player: { ...p } }),
      /already seated at this table/,
    );
    assert.deepEqual(seatView(g, 0).player, p);
    assert.equal(seatView(g, 1).empty, true);
  });

  it("uses the first available seat when no seat is provided", function () {
    const g = Game.createTournament();
    const p1 = Player.fromUser(User.create());
    const p2 = Player.fromUser(User.create());

    sit(g, { seat: 0, player: p1 });
    sit(g, { player: p2 });

    assert.deepEqual(seatView(g, 1).player, p2);
  });

  it("throws when sitting without a seat and the table is full", function () {
    const g = Game.createTournament();

    for (let i = 0; i < g.seats.length; i += 1) {
      sit(g, { seat: i, player: Player.fromUser(User.create()) });
    }

    assert.throws(
      () => sit(g, { player: Player.fromUser(User.create()) }),
      /no empty seats/,
    );
  });

  it("player occupies seat before next hand starts");

  it("allows sitting in tournament during level 1", function () {
    const g = Game.createTournament();
    const p = Player.fromUser(User.create());
    sit(g, { seat: 0, player: p });
    assert.deepEqual(seatView(g, 0).player, p);
  });

  it("rejects sitting in tournament after level 1", function () {
    const g = Game.createTournament();
    g.tournament.level = 2;
    const p = Player.fromUser(User.create());
    assert.throws(() => sit(g, { seat: 0, player: p }), /registration closed/);
  });
});

describe("occupiedAt", function () {
  it("returns the seat a player holds", function () {
    const g = Game.create();
    const p = Player.fromUser(User.create());
    sit(g, { seat: 2, player: p });
    assert.deepEqual(Seat.occupiedAt(g.seats, seatIndex(2)).player, p);
  });

  for (const [name, index] of [
    ["an empty seat", 2],
    ["a seat past the table's last", 9],
  ]) {
    it(`throws rather than read a player from ${name}`, function () {
      const g = Game.create({ seats: 6 });
      assert.throws(
        () => Seat.occupiedAt(g.seats, seatIndex(index)),
        /seat is empty/,
      );
    });
  }
});
