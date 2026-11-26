import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  FIRST_SEAT,
  parseSeatNumber,
  parseTableSize,
  seatIndex,
  toSeatNumber,
} from "../../../src/backend/poker/seat-index.js";

describe("seat-index", () => {
  it("numbers the first seat 1, as hand histories and players count seats", () => {
    assert.equal(toSeatNumber(FIRST_SEAT), 1);
  });

  it("reads a seat number back as the same seat's index", () => {
    assert.equal(parseSeatNumber(toSeatNumber(seatIndex(4)), 6, "seat"), 4);
  });

  it("rejects seat numbers that are not a seat at the table", () => {
    for (const value of [0, 7, 1.5, "2", undefined]) {
      assert.throws(() => parseSeatNumber(value, 6, "seat"), /invalid seat/);
    }
  });

  it("accepts tables of 2 to 9 seats", () => {
    assert.equal(parseTableSize(2, "table_size"), 2);
    assert.equal(parseTableSize(9, "table_size"), 9);
    for (const value of [1, 10, 6.5, "6", undefined]) {
      assert.throws(
        () => parseTableSize(value, "table_size"),
        /invalid table_size/,
      );
    }
  });

  it("rejects positions that are not a seat in the array", () => {
    assert.throws(() => seatIndex(-1), /invalid seat index -1/);
    assert.throws(() => seatIndex(1.5), /invalid seat index 1.5/);
  });
});
