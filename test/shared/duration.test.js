import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { minutesBetween } from "../../src/shared/duration.js";

describe("duration", () => {
  it("counts the whole minutes between two timestamps, rounding to the nearest", () => {
    assert.equal(
      minutesBetween("2026-03-14T10:05:00.000Z", "2026-03-14T11:28:29.000Z"),
      83,
    );
    assert.equal(
      minutesBetween("2026-03-14T10:05:00.000Z", "2026-03-14T11:28:30.000Z"),
      84,
    );
  });
});
