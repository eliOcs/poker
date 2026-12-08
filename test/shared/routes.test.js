import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getHistoryPath,
  getMttPath,
  getTablePath,
  matchHistoryRoute,
  matchLiveRoute,
} from "../../src/shared/routes.js";

describe("routes", () => {
  it("builds the path of every live resource", () => {
    assert.equal(getTablePath("cash", "c1"), "/cash/c1");
    assert.equal(getTablePath("sitngo", "s1"), "/sitngo/s1");
    assert.equal(getTablePath("bots", "b1"), "/learn/bots/b1");
    assert.equal(getTablePath("mtt", "t1", "m1"), "/mtt/m1/tables/t1");
    assert.equal(getMttPath("m1"), "/mtt/m1");
  });

  it("matches the live resource a path names", () => {
    for (const [path, route] of [
      ["/cash/c1", { kind: "cash", tableId: "c1" }],
      ["/sitngo/s1", { kind: "sitngo", tableId: "s1" }],
      ["/learn/bots/b1", { kind: "bots", tableId: "b1" }],
      ["/mtt/m1", { kind: "mtt", tournamentId: "m1" }],
      [
        "/mtt/m1/tables/t1",
        { kind: "mtt_table", tournamentId: "m1", tableId: "t1" },
      ],
      ["/cash/C1", undefined],
      ["/history/c1", undefined],
    ]) {
      assert.deepEqual(matchLiveRoute(path), route, path);
    }
  });

  it("round-trips history paths with and without a hand number", () => {
    assert.equal(getHistoryPath("c1"), "/history/c1");
    assert.equal(getHistoryPath("c1", 12), "/history/c1/12");
    assert.deepEqual(matchHistoryRoute("/history/c1"), {
      tableId: "c1",
      handNumber: undefined,
    });
    assert.deepEqual(matchHistoryRoute("/history/c1/12"), {
      tableId: "c1",
      handNumber: 12,
    });
    assert.equal(matchHistoryRoute("/history/c1/latest"), undefined);
  });
});
