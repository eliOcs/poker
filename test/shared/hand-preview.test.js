import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { summarizeHand } from "../../src/shared/hand-preview.js";

/**
 * @param {string} name
 * @param {object} [seat]
 */
function seat(name, seat = {}) {
  return {
    empty: false,
    player: { id: name.toLowerCase(), name },
    cards: ["??", "??"],
    ...seat,
  };
}

describe("hand preview", () => {
  it("names the winners, biggest first, and the cards shown", () => {
    const view = {
      board: { cards: ["Ah", "Kh", "Qh", "5c", "2d"], phase: "Showdown" },
      winningCards: ["Ah", "Kh", "Qh", "Jh", "Th"],
      seats: [
        seat("Alice", { cards: ["As", "Ad"], isWinner: true, handResult: 200 }),
        { empty: true },
        seat("Bob", {
          cards: ["Jh", "Th"],
          isWinner: true,
          handResult: 1000,
          handRank: "Royal Flush",
        }),
        seat("Carol"),
        seat("Dan", { cards: [] }),
      ],
    };

    assert.deepEqual(summarizeHand(view, "table1", 4), {
      tableId: "table1",
      handNumber: 4,
      board: ["Ah", "Kh", "Qh", "5c", "2d"],
      winningCards: ["Ah", "Kh", "Qh", "Jh", "Th"],
      winners: [
        {
          id: "bob",
          name: "Bob",
          won: 1000,
          handRank: "Royal Flush",
          cards: ["Jh", "Th"],
        },
        { id: "alice", name: "Alice", won: 200, cards: ["As", "Ad"] },
      ],
      shown: [
        { name: "Alice", cards: ["As", "Ad"] },
        { name: "Bob", cards: ["Jh", "Th"] },
      ],
    });
  });
});
