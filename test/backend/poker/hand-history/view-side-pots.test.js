import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  filterHandForPlayer,
  getHandView,
} from "../../../../src/backend/poker/hand-history/view.js";
import {
  coveredAllInHand,
  sidePotHand,
} from "../../../frontend/fixtures/history-hands.js";

/** @param {object} hand */
function seatResults(hand) {
  const view = getHandView(filterHandForPlayer(hand, "player1"), "player1");
  return view.seats.flatMap((seat) =>
    seat.empty
      ? []
      : [
          {
            name: seat.player.name,
            isWinner: seat.isWinner,
            handResult: seat.handResult,
            handRank: seat.handRank,
            netResult: seat.sittingOut ? undefined : seat.netResult,
          },
        ],
  );
}

describe("getHandView with several pots", () => {
  it("names each winner with what they won and the hand that won it", () => {
    assert.deepEqual(seatResults(sidePotHand), [
      {
        name: "Carol",
        isWinner: true,
        handResult: 3000,
        handRank: "Three Qs",
        netResult: 2000,
      },
      {
        name: "Alice",
        isWinner: true,
        handResult: 6000,
        handRank: "Pair of As",
        netResult: 2000,
      },
      {
        name: "Bob",
        isWinner: false,
        handResult: undefined,
        handRank: undefined,
        netResult: -4000,
      },
    ]);
  });

  it("counts a bet nobody called as given back, not won", () => {
    assert.deepEqual(seatResults(coveredAllInHand), [
      {
        name: "Alice",
        isWinner: true,
        handResult: 60000,
        handRank: "Pair of As",
        netResult: 30000,
      },
      {
        name: "Bob",
        isWinner: false,
        handResult: undefined,
        handRank: undefined,
        netResult: -30000,
      },
    ]);
  });
});
