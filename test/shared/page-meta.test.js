import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getPlayerProfileMeta } from "../../src/shared/page-meta.js";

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
});
