import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseTournamentSummary } from "../../../../src/backend/poker/hand-history/parse-tournament-summary.js";
import { finishedSummary } from "../../finished-summary.js";

const [winner, runnerUp] =
  finishedSummary("t1").tournament_finishes_and_winnings;
const MTT = { type: "MTT", flags: ["MTT"] };
const REENTRY = { type: "MTT", flags: ["MTT", "Re-Entry"], rebuy_cost: 5 };

/** @param {Record<string, unknown>} change */
function parseChanged(change) {
  return parseTournamentSummary({ ...finishedSummary("t1"), ...change }, "t1");
}

/** @type {Record<string, unknown>} */
const MALFORMED_FIELDS = {
  spec_version: 1,
  site_name: null,
  tournament_name: 5,
  start_date_utc: "noon",
  end_date_utc: "2026-02-30T00:00:00Z",
  currency: "EUR",
  buyin_amount: -5,
  prize_pool: 1e14,
  fee_amount: "0",
  initial_stack: 0,
};

/** @param {unknown[]} list */
const finishes = (...list) => ({ tournament_finishes_and_winnings: list });
/** @param {unknown[]} list */
const mttFinishes = (...list) => ({ ...MTT, ...finishes(...list) });
/** @param {unknown[]} list */
const rebuys = (...list) => ({ ...REENTRY, tournament_rebuys: list });
/** @param {Record<string, unknown>} change */
const winnerWith = (change) => finishes({ ...winner, ...change });
const p1Rebuy = { player_name: "p1", rebuys: 1 };
const PLACES = /place each of its players once/;
const NOT_REENTRY = /outside a re-entry MTT/;
const TWICE = /lists a player twice/;

/** @type {[string, Record<string, unknown>, RegExp][]} */
const REFUSED = [
  ["another tournament's number", { tournament_number: "t2" }, /number/],
  ["an unknown kind of tournament", { type: "Freeroll" }, /at type/],
  ["flags that are not a list", { flags: "MTT" }, /flags/],
  ["a flag that is not text", { flags: [1] }, /at flags\[0\]/],
  ["no speed", { speed: undefined }, /speed/],
  ["a nameless speed", { speed: { type: "", round_time: 15 } }, /speed.type/],
  ["endless levels", { speed: { type: "x", round_time: 0 } }, /round_time/],
  ["no players", { player_count: 0 }, /player_count/],
  [
    "finishes that are not a list",
    { tournament_finishes_and_winnings: {} },
    /winnings/,
  ],
  [
    "a finish that is not an object",
    finishes(null),
    /at tournament_finishes_and_winnings\[0\]/,
  ],
  ["a finish without a player", winnerWith({ player_name: "" }), /player_name/],
  ["a finish in place zero", winnerWith({ finish_position: 0 }), /position/],
  ["a player still playing", winnerWith({ still_playing: true }), /playing/],
  ["a prize that is not a number", winnerWith({ prize: "10" }), /prize/],
  ["a Sit & Go without a winner", finishes(runnerUp), /a winner/],
  ["an MTT player who finished twice", mttFinishes(winner, winner), TWICE],
  ["fewer MTT finishes than players", { ...MTT, player_count: 3 }, PLACES],
  [
    "an MTT place beyond its players",
    mttFinishes(winner, { ...runnerUp, finish_position: 9 }),
    PLACES,
  ],
  [
    "two MTT winners",
    mttFinishes(winner, { ...runnerUp, finish_position: 1 }),
    PLACES,
  ],
  [
    "rebuys without re-entry",
    { tournament_rebuys: [], rebuy_cost: 5 },
    NOT_REENTRY,
  ],
  ["a rebuy cost without re-entry", { rebuy_cost: 5 }, NOT_REENTRY],
  ["rebuys in a Sit & Go", { ...rebuys(p1Rebuy), type: "STT" }, NOT_REENTRY],
  ["re-entry without its rebuys", REENTRY, /tournament_rebuys/],
  [
    "re-entry without a rebuy cost",
    { ...rebuys(), rebuy_cost: undefined },
    /cost/,
  ],
  ["a rebuy that is not an object", rebuys(1), /at tournament_rebuys\[0\]/],
  ["a rebuy without a player", rebuys({ ...p1Rebuy, player_name: 7 }), /name/],
  [
    "a rebuy count written as text",
    rebuys({ ...p1Rebuy, rebuys: "1" }),
    /rebuys/,
  ],
  ["two rebuy counts for one player", rebuys(p1Rebuy, p1Rebuy), TWICE],
  [
    "a rebuy by an unlisted player",
    rebuys({ ...p1Rebuy, player_name: "p9" }),
    /not list/,
  ],
];

describe("parsing a tournament summary", () => {
  it("reads a summary as the app writes it, with amounts in cents", () => {
    assert.deepEqual(parseChanged({}), {
      ...finishedSummary("t1"),
      buyin_amount: 500,
      initial_stack: 500000,
      prize_pool: 1000,
      tournament_finishes_and_winnings: [
        { ...winner, prize: 1000 },
        { ...runnerUp, prize: 0 },
      ],
    });
  });

  it("reads a re-entry tournament's rebuys", () => {
    const summary = parseChanged(rebuys({ ...p1Rebuy, rebuys: 2 }));

    assert.equal(summary.rebuy_cost, 500);
    assert.deepEqual(summary.tournament_rebuys, [
      { player_name: "p1", rebuys: 2 },
    ]);
  });

  it("reads a Sit & Go summary listing a player seated after it counted", () => {
    assert.equal(parseChanged({ player_count: 1 }).player_count, 1);
  });

  it("reads a Sit & Go summary that places two players first", () => {
    const tie = { ...runnerUp, finish_position: 1 };
    const { tournament_finishes_and_winnings } = parseChanged(
      finishes(winner, tie),
    );

    assert.equal(tournament_finishes_and_winnings[1]?.finish_position, 1);
  });

  it("refuses a summary that is not an object", () => {
    assert.throws(
      () => parseTournamentSummary([winner], "t1"),
      /invalid summary of t1/,
    );
  });

  for (const [field, value] of Object.entries(MALFORMED_FIELDS)) {
    it(`refuses a summary with a ${field} of ${JSON.stringify(value)}`, () => {
      assert.throws(() => parseChanged({ [field]: value }), new RegExp(field));
    });
  }

  for (const [what, change, error] of REFUSED) {
    it(`refuses a summary with ${what}`, () => {
      assert.throws(() => parseChanged(change), error);
    });
  }
});
