import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getHandMeta,
  getPlayerProfileMeta,
} from "../../src/shared/page-meta.js";

describe("page meta", () => {
  const player = {
    id: "alice",
    name: "Alice",
    joinedAt: "2026-03-04T10:00:00.000Z",
    totalHands: 1234,
    totalNetWinnings: 52000,
    recentGames: [{}, {}],
  };

  it("titles a profile after its player, out of search results", () => {
    const meta = getPlayerProfileMeta(player);

    assert.equal(meta.title, "Alice's poker profile | Pluton Poker");
    assert.equal(meta.noindex, true);
  });

  it("previews a profile with a picture of its player", () => {
    assert.deepEqual(getPlayerProfileMeta(player).image, {
      path: "/players/alice/preview.png",
      alt: "Alice's avatar and poker results",
    });
  });

  it("sums up a player's results", () => {
    assert.equal(
      getPlayerProfileMeta(player).description,
      "Alice has played 1,234 hands in 2 games on Pluton Poker, +$520 in play money. Playing since March 2026.",
    );
  });

  it("counts a single hand and game in the singular", () => {
    const { description } = getPlayerProfileMeta({
      ...player,
      totalHands: 1,
      totalNetWinnings: -150,
      recentGames: player.recentGames.slice(1),
    });

    assert.match(description, /played 1 hand in 1 game on .*, -\$1\.50 in/);
  });

  it("introduces a player who has not played yet", () => {
    assert.equal(
      getPlayerProfileMeta({ ...player, totalHands: 0, recentGames: [] })
        .description,
      "Alice plays Texas Hold'em with friends on Pluton Poker. Playing since March 2026.",
    );
  });

  describe("of a hand", () => {
    const hand = {
      tableId: "table1",
      handNumber: 4,
      board: ["Ah", "Kh", "Qh", "5c", "Td"],
      winningCards: ["Ah", "Kh", "Qh", "Jh", "Th"],
      winners: [
        {
          id: "bob",
          name: "Bob",
          won: 1000,
          handRank: "Royal Flush",
          cards: ["Jh", "Th"],
        },
      ],
      shown: [
        { name: "Alice", cards: ["As", "Ad"] },
        { name: "Bob", cards: ["Jh", "Th"] },
      ],
    };

    it("titles a hand after its winner, out of search results", () => {
      const meta = getHandMeta(hand);

      assert.equal(meta.title, "Hand #4: Bob wins $10 | Pluton Poker");
      assert.equal(meta.noindex, true);
    });

    it("previews a hand with a picture of it", () => {
      assert.deepEqual(getHandMeta(hand).image, {
        path: "/history/table1/4/preview.png",
        alt: "Bob wins $10: their cards and the board",
      });
    });

    it("tells how a showdown went", () => {
      assert.equal(
        getHandMeta(hand).description,
        "Bob wins $10 with Royal Flush. Board: A♥ K♥ Q♥ 5♣ 10♦. Shown: Alice A♠ A♦, Bob J♥ 10♥. Replay the hand on Pluton Poker.",
      );
    });

    it("tells of a hand won before the flop", () => {
      const [{ id, name, won, cards }] = hand.winners;
      const bob = { id, name, won, cards };

      assert.equal(
        getHandMeta({ ...hand, board: [], winners: [bob], shown: [] })
          .description,
        "Bob wins $10 when everyone else folds before the flop. Replay the hand on Pluton Poker.",
      );
    });

    it("names every winner, and their hand when they share it", () => {
      const [bob] = hand.winners;
      const alice = { ...bob, id: "alice", name: "Alice", won: 500 };
      const split = getHandMeta({ ...hand, winners: [bob, alice] });
      const sidePot = getHandMeta({
        ...hand,
        winners: [bob, { ...alice, handRank: "Two Pair" }],
      });

      assert.equal(
        split.title,
        "Hand #4: Bob and Alice win $15 | Pluton Poker",
      );
      assert.match(
        split.description,
        /^Bob and Alice win \$15 with Royal Flush\./,
      );
      assert.match(sidePot.description, /^Bob and Alice win \$15\. Board/);
    });
  });
});
