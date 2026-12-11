import { describe, it, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { createHistoryRoutes } from "../../src/backend/history-routes.js";
import { writeHandToFile } from "../../src/backend/poker/hand-history/io.js";
import * as Store from "../../src/backend/store.js";
import { DEFAULT_SETTINGS } from "../../src/backend/user.js";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { countColor, readPixels } from "./preview-pixels.js";

/** @type {string | undefined} */
let dataDir;

beforeEach(async () => {
  dataDir = await createTempDataDir();
  process.env.DATA_DIR = dataDir;
});
afterEach(async () => {
  Store._reset();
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
 * Answers a GET for a path as the server routes it.
 * @param {string} path
 * @param {object} [options]
 * @param {Record<string, object>} [options.users]
 * @param {Record<string, string>} [options.headers]
 */
async function request(path, { users = {}, headers = {} } = {}) {
  const route = createHistoryRoutes(users).find((candidate) =>
    candidate.path.test(path),
  );
  const response = { status: 0, headers: {}, body: "" };
  await route.handler({
    req: { headers },
    res: {
      setHeader() {},
      writeHead(status, responseHeaders = {}) {
        response.status = status;
        response.headers = responseHeaders;
      },
      end(chunk) {
        response.body = chunk;
      },
    },
    match: path.match(route.path),
    log: { context: {} },
  });
  return response;
}

describe("history routes", () => {
  it("titles a linked hand after its winner, hiding unshown cards", async () => {
    writeFoldedHand();

    const { body: html } = await request("/history/table1/1");

    assert.match(
      html,
      /<title>Hand #1: Bob wins \$75 \| Pluton Poker<\/title>/,
    );
    assert.match(
      html,
      /content="Bob wins \$75 when everyone else folds before the flop\./,
    );
    assert.doesNotMatch(html, /[AKQJ][♥♣]/);
  });

  it("previews a linked hand with a picture of its winner", async () => {
    writeFoldedHand();
    Store.initialize(":memory:");
    Store.saveUser({
      id: "player2",
      name: "Bob",
      settings: { ...DEFAULT_SETTINGS, avatar: DEFAULT_AVATAR },
    });

    const { body: html } = await request("/history/table1/1");
    const picture = await request("/history/table1/1/preview.png");

    assert.match(
      html,
      /property="og:image" content="https:\/\/plutonpoker\.com\/history\/table1\/1\/preview\.png"/,
    );
    assert.equal(picture.headers["content-type"], "image/png");
    assert.ok(
      countColor(
        await readPixels(picture.body),
        DEFAULT_AVATAR.background.color,
      ) > 10_000,
    );
    await assert.rejects(request("/history/table1/2/preview.png"), {
      status: 404,
    });
  });

  it("titles a table's history after the game it was", async () => {
    writeFoldedHand();

    const { body: html } = await request("/history/table1");

    assert.match(
      html,
      /<title>Hand history: \$25\/\$50 cash game \| Pluton Poker<\/title>/,
    );
    assert.match(
      html,
      /content="1 hand of a 2-max \$25\/\$50 Texas Hold&#39;em cash game with Alice and Bob, from January 1, 2026\. Replay every hand on Pluton Poker\."/,
    );
  });

  it("titles a table or a hand it does not have generically", async () => {
    writeFoldedHand();

    for (const path of ["/history/table2", "/history/table1/2"]) {
      assert.match(
        (await request(path)).body,
        /<title>Hand history \| Pluton Poker<\/title>/,
      );
    }
  });

  it("returns replay snapshots without exposing unshown opponent cards", async () => {
    writeFoldedHand();

    const { headers, body } = await request("/api/history/table1/1", {
      users: {
        player1: {
          id: "player1",
          name: "Alice",
          settings: { volume: 0.75, vibration: true },
        },
      },
      headers: { cookie: "phg=player1" },
    });

    assert.equal(headers["content-type"], "application/json");
    const payload = JSON.parse(body);
    assert.ok(payload.hand);
    assert.ok(payload.view);
    assert.ok(payload.replay.steps.length > 1);
    assert.deepEqual(payload.hand.rounds[0].actions[1].cards, ["??", "??"]);
    assert.deepEqual(payload.replay.steps[0].view.seats[1].cards, ["??", "??"]);
    assert.deepEqual(payload.replay.steps.at(-1).view, payload.view);
  });
});
