import { describe, it } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { parsePreflopTable } from "../../../src/backend/poker/preflop-river-outcomes.js";

const TABLE = JSON.parse(
  readFileSync(
    new URL(
      "../../../src/backend/poker/preflop-river-outcomes.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

/**
 * @param {(table: any) => void} corrupt
 */
function parseCorrupted(corrupt) {
  const table = structuredClone(TABLE);
  corrupt(table);
  return () => parsePreflopTable(table);
}

describe("preflop river outcome table", () => {
  it("is refused unless it is an object", () => {
    assert.throws(() => parsePreflopTable([]), /is not an object/);
  });

  it("is refused when a starting hand is missing", () => {
    assert.throws(
      parseCorrupted((table) => delete table["22"]),
      /lacks 22/,
    );
  });

  it("is refused when it names an unknown hand", () => {
    assert.throws(
      parseCorrupted((table) => {
        table["22"]["five of a kind"] = table["22"].pair;
      }),
      /Unknown hand in preflop table: 22 five of a kind/,
    );
  });

  it("is refused when an entry has no runout count", () => {
    assert.throws(
      parseCorrupted((table) => {
        table["22"].pair.runouts = 0;
      }),
      /Invalid preflop table entry: 22 pair/,
    );
  });

  it("is refused when an example card cannot be read", () => {
    assert.throws(
      parseCorrupted((table) => {
        table["22"].pair.example = "2s 2h Xx ? ?";
      }),
      /Invalid example card in preflop table: Xx/,
    );
  });

  it("is refused when an example does not fit the hole cards", () => {
    assert.throws(
      parseCorrupted((table) => {
        table["22"].pair.example = "2s 2h ? ?";
      }),
      /Invalid preflop table example: 22 pair/,
    );
  });

  it("is refused when a hand's runouts do not add up", () => {
    assert.throws(
      parseCorrupted((table) => {
        table["22"].pair.runouts += 1;
      }),
      /runouts do not add up for 22/,
    );
  });
});
