import { describe, it, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { createHistoryRoutes } from "../../src/backend/history-routes.js";
import { writeHandToFile } from "../../src/backend/poker/hand-history/io.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";

/** @type {string | undefined} */
let dataDir;

beforeEach(async () => {
  dataDir = await createTempDataDir();
  process.env.DATA_DIR = dataDir;
});
afterEach(async () => {
  restoreDataDir();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

/**
 * A hand Alice folds before the flop, so nobody shows their cards.
 */
function writeFoldedHand() {
  writeHandToFile("table1", {
    spec_version: "1.4.6",
    site_name: "Pluton Poker",
    game_number: "table1-1",
    start_date_utc: "2026-01-01T00:00:00Z",
    game_type: "Holdem",
    bet_limit: { bet_type: "NL" },
    table_size: 2,
    dealer_seat: 0,
    small_blind_amount: 25,
    big_blind_amount: 50,
    ante_amount: 0,
    players: [
      { id: "player1", seat: 0, name: "Alice", starting_stack: 1000 },
      { id: "player2", seat: 1, name: "Bob", starting_stack: 1000 },
    ],
    rounds: [
      {
        id: 0,
        street: "Preflop",
        actions: [
          {
            action_number: 1,
            player_id: "player1",
            action: "Dealt Cards",
            cards: ["Ah", "Kh"],
          },
          {
            action_number: 2,
            player_id: "player2",
            action: "Dealt Cards",
            cards: ["Qc", "Jc"],
          },
          {
            action_number: 3,
            player_id: "player1",
            action: "Post SB",
            amount: 25,
          },
          {
            action_number: 4,
            player_id: "player2",
            action: "Post BB",
            amount: 50,
          },
          { action_number: 5, player_id: "player1", action: "Fold" },
        ],
      },
    ],
    pots: [
      {
        number: 0,
        amount: 75,
        winning_hand: null,
        player_wins: [
          { player_id: "player2", win_amount: 75, contributed_rake: 0 },
        ],
      },
    ],
  });
}

/**
 * The page a link to a history path serves, as HTML.
 * @param {string} path
 */
async function requestHistoryPage(path) {
  const [route] = createHistoryRoutes({});
  let html = "";
  await route.handler({
    req: { headers: {} },
    res: {
      writeHead(status) {
        assert.equal(status, 200);
      },
      end(chunk) {
        html = chunk;
      },
    },
    match: path.match(route.path),
    log: { context: {} },
  });
  return html;
}

describe("history routes", () => {
  it("titles a linked hand after its winner, hiding unshown cards", async () => {
    writeFoldedHand();

    const html = await requestHistoryPage("/history/table1/1");

    assert.match(
      html,
      /<title>Hand #1: Bob wins \$75 \| Pluton Poker<\/title>/,
    );
    assert.match(html, /content="Bob wins \$75 before the flop\./);
    assert.doesNotMatch(html, /[AKQJ][♥♣]/);
  });

  it("titles a table's history, or a hand it does not have, generically", async () => {
    writeFoldedHand();

    for (const path of ["/history/table1", "/history/table1/2"]) {
      assert.match(
        await requestHistoryPage(path),
        /<title>Hand history \| Pluton Poker<\/title>/,
      );
    }
  });

  it("returns replay snapshots without exposing unshown opponent cards", async () => {
    writeFoldedHand();

    const route = createHistoryRoutes({
      player1: {
        id: "player1",
        name: "Alice",
        settings: { volume: 0.75, vibration: true },
      },
    })[2];
    let body = "";
    const response = {
      setHeader() {},
      writeHead(status, headers) {
        assert.equal(status, 200);
        assert.equal(headers["content-type"], "application/json");
      },
      end(chunk) {
        body = chunk;
      },
    };

    await route.handler({
      req: { headers: { cookie: "phg=player1" } },
      res: response,
      match: ["/api/history/table1/1", "table1", "1"],
      log: { context: {} },
    });

    const payload = JSON.parse(body);
    assert.ok(payload.hand);
    assert.ok(payload.view);
    assert.ok(payload.replay.steps.length > 1);
    assert.deepEqual(payload.hand.rounds[0].actions[1].cards, ["??", "??"]);
    assert.deepEqual(payload.replay.steps[0].view.seats[1].cards, ["??", "??"]);
    assert.deepEqual(payload.replay.steps.at(-1).view, payload.view);
  });
});
