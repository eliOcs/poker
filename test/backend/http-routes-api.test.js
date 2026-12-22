import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { createRoutes } from "../../src/backend/http-routes.js";
import { findChapter } from "../../src/backend/learn-chapters.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import * as Store from "../../src/backend/store.js";
import * as Stakes from "../../src/shared/stakes.js";
import { HELP_ARTICLES } from "../../src/shared/help-articles.js";
import { escapeHtml } from "../../src/backend/escape-html.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { serveRoutes } from "./serve-routes.js";
import { spectatorView } from "./poker/test-helpers.js";

describe("http routes", () => {
  const user = { id: "alice", name: "Alice", settings: {} };
  /** @type {Map<string, import("../../src/backend/poker/game.js").Game>} */
  let games;
  /** @type {Awaited<ReturnType<typeof serveRoutes>>} */
  let server;
  /** @type {string} */
  let dataDir;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    Store._reset();
    Store.initialize(":memory:");
    games = new Map();
    const users = { [user.id]: user };
    server = await serveRoutes(
      createRoutes(users, games, () => {}, {}),
      {
        users,
        games,
      },
    );
  });

  afterEach(async () => {
    await server.close();
    Store.close();
    restoreDataDir();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("starts a new guest for a session nobody stored", async () => {
    const response = await server.request("/api/users/me", {
      userId: "ghost",
    });

    const { id } = await response.json();
    assert.notEqual(id, "ghost");
    assert.ok(
      String(response.headers.get("set-cookie")).startsWith(`phg=${id};`),
    );
  });

  it("shares the session cookie across the configured domain", async (t) => {
    const domain = process.env.DOMAIN;
    t.after(() => {
      if (domain === undefined) delete process.env.DOMAIN;
      else process.env.DOMAIN = domain;
    });
    process.env.DOMAIN = "plutonpoker.com";

    const response = await server.request("/api/users/me", {
      userId: user.id,
    });

    assert.match(
      String(response.headers.get("set-cookie")),
      /Domain=plutonpoker\.com;/,
    );
  });

  it("answers the health check", async () => {
    const response = await server.request("/up");

    assert.equal(await response.text(), "OK");
  });

  it("serves frontend files and answers 404 for anything else", async () => {
    const found = await server.request("/app.css");
    const missing = await server.request("/missing.css");
    const posted = await server.request("/app.css", { method: "POST" });

    assert.equal(found.status, 200);
    assert.equal(missing.status, 404);
    assert.equal(posted.status, 404);
  });

  it("titles every help article for search engines to index, and lists it in the sitemap", async () => {
    const sitemap = await (await server.request("/sitemap.xml")).text();

    for (const article of HELP_ARTICLES) {
      const path = `/help/${article.slug}`;
      const page = await (await server.request(path)).text();

      assert.ok(
        page.includes(
          `<title>${escapeHtml(article.title)} | Pluton Poker</title>`,
        ),
      );
      assert.doesNotMatch(page, /noindex/);
      assert.ok(sitemap.includes(`<loc>https://plutonpoker.com${path}</loc>`));
    }
    assert.ok(sitemap.includes("<loc>https://plutonpoker.com/help</loc>"));
  });

  it("titles a learn chapter for search engines to index, and lists it in the sitemap", async () => {
    const page = await (await server.request("/learn/how-a-hand-works")).text();

    assert.ok(page.includes(escapeHtml("How a hand of Texas Hold'em works")));
    assert.doesNotMatch(page, /noindex/);
    assert.match(
      await (await server.request("/sitemap.xml")).text(),
      /<loc>https:\/\/plutonpoker.com\/learn\/how-a-hand-works<\/loc>/,
    );
  });

  it("titles a page by its path, whatever its query", async () => {
    const response = await server.request("/about?modal=settings");

    assert.match(
      await response.text(),
      /<title>About \| Pluton Poker<\/title>/,
    );
  });

  it("points crawlers at a sitemap of pages it serves", async () => {
    const robots = await server.request("/robots.txt");
    const sitemap = await server.request("/sitemap.xml");
    const pages = [...(await sitemap.text()).matchAll(/<loc>(.+?)<\/loc>/g)];
    const responses = await Promise.all(
      pages.map(([, url]) => server.request(new URL(url).pathname)),
    );

    assert.match(
      await robots.text(),
      /^Sitemap: https:\/\/plutonpoker\.com\/sitemap\.xml$/m,
    );
    assert.equal(
      sitemap.headers.get("content-type"),
      "application/xml; charset=utf-8",
    );
    assert.ok(pages.length > 0);
    for (const response of responses) {
      assert.equal(
        response.headers.get("content-type"),
        "text/html; charset=utf-8",
      );
    }
  });

  it("opens a cash table at the default stakes when none are asked for", async () => {
    const response = await server.request("/cash", {
      method: "POST",
      userId: user.id,
      body: {},
    });

    const { id } = await response.json();
    const game = /** @type {import("../../src/backend/poker/game.js").Game} */ (
      games.get(id)
    );
    assert.deepEqual(spectatorView(game).blinds, {
      ante: 0,
      small: Stakes.DEFAULT.small,
      big: Stakes.DEFAULT.big,
    });
  });

  it("refuses a cash table at stakes it does not offer", async () => {
    const response = await server.request("/cash", {
      method: "POST",
      userId: user.id,
      body: { small: 3, big: 7 },
    });

    assert.equal(response.status, 400);
  });

  it("lists a table's hands and shows one, answering 404 for a missing hand", async () => {
    const game = PokerGame.create({ kind: "cash" });
    game.seats[0] = Seat.occupied({ id: user.id }, 1000);
    game.seats[1] = Seat.occupied({ id: "bob" }, 1000);
    game.handNumber = 1;
    HandHistory.startHand(game);
    HandHistory.recordBlind(game.id, user.id, "sb", 25);
    HandHistory.recordBlind(game.id, "bob", "bb", 50);
    await HandHistory.finalizeHand(game, [
      {
        potAmount: 75,
        winners: [1],
        awards: [{ seat: 1, amount: 75 }],
      },
    ]);
    HandHistory.clearRecorder(game.id);

    const list = await (
      await server.request(`/api/history/${game.id}`, { userId: user.id })
    ).json();
    const hand = await server.request(`/api/history/${game.id}/1`, {
      userId: user.id,
    });
    const missing = await server.request(`/api/history/${game.id}/2`, {
      userId: user.id,
    });

    assert.deepEqual(
      list.hands.map(
        (/** @type {{ hand_number: number }} */ summary) => summary.hand_number,
      ),
      [1],
    );
    assert.equal(hand.status, 200);
    assert.equal(missing.status, 404);
  });

  it("deals a preflop scenario and grades an answer", async () => {
    const scenario = await (await server.request("/api/learn/scenario")).json();
    const graded = await server.request("/api/learn/evaluate", {
      method: "POST",
      body: { id: "HJ_VS_LJ_OPEN-22", frequencies: [90, 0, 10], raiseTo: 8.5 },
    });

    assert.equal(typeof scenario.id, "string");
    assert.equal((await graded.json()).grade, "optimal");
  });

  it("serves a chapter's steps and moves past one", async () => {
    const path = "/api/learn/chapters/how-a-hand-works/steps/0";
    const step = await (await server.request(path)).json();
    const answered = await server.request(path, {
      method: "POST",
      body: { action: "next" },
    });

    assert.equal(step.kind, "say");
    assert.equal((await answered.json()).next.index, 1);
  });

  it("counts a chapter finished once its last step is answered", async () => {
    const { steps } = findChapter("how-a-hand-works");
    const last = steps.length - 1;
    const { entry } = /** @type {(typeof steps)[number]} */ (steps[last]);
    const progress = async () =>
      (await server.request("/api/learn/progress", { userId: user.id })).json();
    const before = await progress();

    await server.request(`/api/learn/chapters/how-a-hand-works/steps/${last}`, {
      method: "POST",
      userId: user.id,
      body: { action: entry.kind === "act" ? entry.expect : "next" },
    });

    assert.deepEqual(before, { finished: [] });
    assert.deepEqual(await progress(), { finished: ["how-a-hand-works"] });
  });
});
