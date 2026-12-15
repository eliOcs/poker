import { describe, it } from "node:test";
import assert from "node:assert";
import * as TableLog from "../../../src/backend/poker/table-log.js";
import { TABLE_LOG_LIMIT } from "../../../src/shared/table-log.js";

/** @param {number} n */
const emote = (n) => ({
  kind: /** @type {const} */ ("emote"),
  seat: /** @type {import('../../../src/backend/poker/seat-index.js').SeatIndex} */ (
    0
  ),
  name: "Alice",
  emoji: `${n}`,
});

describe("table log", () => {
  it("keeps only the latest entries while their ids keep counting", () => {
    /** @type {import('../../../src/backend/poker/table-log.js').TableLogEntry[]} */
    const log = [];
    for (let n = 1; n <= TABLE_LOG_LIMIT + 2; n += 1) {
      TableLog.append(log, emote(n));
    }

    assert.equal(log.length, TABLE_LOG_LIMIT);
    assert.deepEqual([log[0]?.id, log.at(-1)?.id], [3, TABLE_LOG_LIMIT + 2]);
    assert.deepEqual(
      TableLog.entriesAfter(log, TABLE_LOG_LIMIT + 1).map(({ id }) => id),
      [TABLE_LOG_LIMIT + 2],
    );
  });
});
