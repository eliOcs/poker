import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as Id from "../../src/backend/id.js";

describe("ids", () => {
  it("never repeats among ids made in the same burst", () => {
    const ids = Array.from({ length: 10_000 }, () => Id.generate());

    assert.equal(new Set(ids).size, ids.length);
  });

  it("sorts an id made later after an earlier one", async () => {
    const earlier = Id.generate();
    await new Promise((resolve) => setTimeout(resolve, 2));

    assert.ok(Id.generate() > earlier);
  });
});
