import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { summarizeTournament } from "../../src/shared/tournament-preview.js";
import { getTournamentMeta } from "../../src/shared/page-meta.js";

/**
 * A tournament view, as the lobby gets it, with only what a link tells.
 * @param {object} [overrides]
 */
function view(overrides = {}) {
  return {
    id: "mtt1",
    name: "Friday Deepstack",
    owner: { id: "owner", name: "Alice" },
    status: "registration",
    buyIn: 1000,
    prizePool: 3000,
    tableSize: 6,
    speed: "turbo",
    maxRebuys: 2,
    entryPeriodOpen: true,
    entrants: [
      { playerId: "alice", name: "Alice", status: "registered" },
      { playerId: "bob", name: "Bob", status: "registered" },
      { playerId: "carol", name: "Carol", status: "registered" },
    ],
    ...overrides,
  };
}

/** @param {object} [overrides] */
function describeTournament(overrides) {
  return getTournamentMeta(summarizeTournament(view(overrides))).description;
}

describe("tournament preview", () => {
  it("titles a tournament after its name, out of search results", () => {
    const meta = getTournamentMeta(summarizeTournament(view()));

    assert.equal(meta.title, "Friday Deepstack | Pluton Poker");
    assert.equal(meta.noindex, true);
  });

  it("titles one of its tables after the table and the tournament", () => {
    assert.equal(
      getTournamentMeta(summarizeTournament(view()), "Table 2").title,
      "Table 2, Friday Deepstack | Pluton Poker",
    );
  });

  it("tells how it is played and invites players to register", () => {
    assert.equal(
      describeTournament(),
      "Alice's Texas Hold'em tournament: $10 buy-in, 6-max, Turbo, up to 2 rebuys. 3 players registered so far. Register and play: free, play money.",
    );
  });

  it("tells how many players are left while it runs", () => {
    const entrants = view().entrants.map((entrant, index) => ({
      ...entrant,
      status: index === 0 ? "eliminated" : "seated",
    }));

    assert.equal(
      describeTournament({
        status: "running",
        owner: { id: "owner" },
        maxRebuys: 1,
        entrants,
      }),
      "A Texas Hold'em tournament: $10 buy-in, 6-max, Turbo, up to 1 rebuy. Playing now: 2 of 3 players left, $30 prize pool. Late registration is open.",
    );
    assert.match(
      describeTournament({
        status: "running",
        entryPeriodOpen: false,
        entrants,
      }),
      /prize pool\.$/,
    );
  });

  it("names the winner once it is over", () => {
    const entrants = view().entrants.map((entrant, index) => ({
      ...entrant,
      status: index === 1 ? "winner" : "eliminated",
    }));
    const unnamed = entrants.map(({ playerId, status }) => ({
      playerId,
      status,
    }));

    assert.match(
      describeTournament({ status: "finished", maxRebuys: 0, entrants }),
      /, no rebuys\. Bob won the \$30 prize pool against 2 players\.$/,
    );
    assert.match(
      describeTournament({ status: "finished", entrants: unnamed }),
      /A player won/,
    );
  });
});
