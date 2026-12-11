import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  HELP_ARTICLES,
  createHelpRoutes,
} from "../../src/backend/help-routes.js";
import { serveRoutes } from "./serve-routes.js";

describe("help routes", () => {
  /** @type {Awaited<ReturnType<typeof serveRoutes>>} */
  let server;

  before(async () => {
    server = await serveRoutes(createHelpRoutes());
  });

  after(async () => {
    await server.close();
  });

  it("lists every article on the help center's front page", async () => {
    const page = await (await server.request("/help")).text();

    assert.match(page, /<title>Help \| Pluton Poker<\/title>/);
    for (const { slug } of HELP_ARTICLES) {
      assert.match(page, new RegExp(`href="/help/${slug}"`));
    }
  });

  it("serves each article as a page search engines may index", async () => {
    for (const { slug, title } of HELP_ARTICLES) {
      const page = await (await server.request(`/help/${slug}`)).text();

      assert.ok(page.includes(`<h1>${title.replaceAll("'", "&#39;")}</h1>`));
      assert.match(
        page,
        new RegExp(
          `rel="canonical" href="https://plutonpoker.com/help/${slug}"`,
        ),
      );
      assert.doesNotMatch(page, /noindex/);
      assert.doesNotMatch(page, /<script/);
    }
  });

  it("lists every article in the sitemap", async () => {
    const sitemap = await readFile("src/frontend/sitemap.xml", "utf8");

    const paths = [
      "/help",
      ...HELP_ARTICLES.map(({ slug }) => `/help/${slug}`),
    ];

    for (const path of paths) {
      assert.ok(sitemap.includes(`<loc>https://plutonpoker.com${path}</loc>`));
    }
  });
});
