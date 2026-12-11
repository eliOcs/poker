import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BOTS } from "../../src/backend/bot-roster.js";
import { summarizeTableHistory } from "../../src/backend/table-history-summary.js";
import { getTableHistoryMeta } from "../../src/shared/page-meta.js";

/**
 * @typedef {import("../../src/backend/poker/hand-history/index.js").OHHHand} OHHHand
 */

/**
 * A recorded hand, with only what a history's summary reads.
 * @param {Array<{ id: string, name: string | null }>} players
 * @param {Partial<OHHHand>} [fields]
 * @returns {OHHHand}
 */
function hand(players, fields = {}) {
  return /** @type {OHHHand} */ ({
    start_date_utc: "2026-12-11T20:00:00Z",
    table_size: 6,
    small_blind_amount: 0.25,
    big_blind_amount: 0.5,
    players: players.map((player, seat) => ({ ...player, seat })),
    ...fields,
  });
}

/**
 * @param {OHHHand} first
 * @param {OHHHand[]} rest
 */
function describeHistory(first, ...rest) {
  const { title, description } = getTableHistoryMeta(
    summarizeTableHistory([first, ...rest]),
  );
  return `${title} / ${description}`;
}

/** @param {string} name */
const player = (name) => ({ id: name.toLowerCase(), name });

/**
 * @param {"STT" | "MTT"} type
 * @returns {Partial<OHHHand>}
 */
const tournament = (type) => ({
  table_name: "Table 2",
  tournament_info: /** @type {OHHHand["tournament_info"]} */ ({
    type,
    name: "Friday Deepstack",
    buyin_amount: 10,
  }),
});

describe("table history summary", () => {
  it("names a cash table's stakes and everyone who played, the first few by name", () => {
    const names = ["Alice", "Bob", "Carol", "Dan", "Erin", "Frank"];

    const summary = describeHistory(
      hand(names.slice(0, 3).map(player)),
      hand([...names.slice(3).map(player), { id: "x", name: null }]),
    );

    assert.equal(
      summary,
      "Hand history: $0.25/$0.50 cash game | Pluton Poker / 2 hands of a 6-max $0.25/$0.50 Texas Hold'em cash game with Alice, Bob, Carol, Dan, and 3 others, from December 11, 2026. Replay every hand on Pluton Poker.",
    );
  });

  it("names a Sit & Go's buy-in and a tournament table's name", () => {
    const players = [player("Alice"), player("Bob")];

    assert.match(
      describeHistory(hand(players, tournament("STT"))),
      /^Hand history: \$10 Sit & Go \| Pluton Poker \/ 1 hand of a \$10 Texas Hold'em Sit & Go for 6 players with Alice and Bob,/,
    );
    assert.match(
      describeHistory(hand(players, tournament("MTT"))),
      /^Hand history: Table 2, Friday Deepstack \| Pluton Poker \/ 1 hand at Table 2 of Friday Deepstack, a \$10 Texas Hold'em tournament, with Alice and Bob,/,
    );
  });

  it("tells a bot table by its bots, naming the learner when they have a name", () => {
    const bots = BOTS.slice(0, 5).map((bot) => bot.player);

    assert.match(
      describeHistory(hand([player("Alice"), ...bots])),
      /^Hand history: Texas Hold'em against bots \| Pluton Poker \/ 1 hand Alice played against bots,/,
    );
    assert.match(
      describeHistory(hand([{ id: "guest", name: null }, ...bots])),
      / \/ 1 hand a guest played against bots,/,
    );
  });
});
