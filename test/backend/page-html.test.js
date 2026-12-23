import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import { gunzipSync } from "node:zlib";
import { respondWithPage } from "../../src/backend/page-html.js";
import {
  ASSET_VERSION,
  findStaticFile,
  getFilePath,
} from "../../src/backend/static-files.js";

/**
 * Requests a page through a server that serves only that page.
 * @param {import('node:test').TestContext} t
 * @param {string} pathname
 * @param {Record<string, string>} [headers]
 * @returns {Promise<{ response: http.IncomingMessage, body: Buffer }>}
 */
async function fetchPage(t, pathname, headers = {}) {
  const server = http.createServer((req, res) => {
    void respondWithPage(req, res, pathname);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { port } = /** @type {import("node:net").AddressInfo} */ (
    server.address()
  );
  return new Promise((resolve, reject) => {
    http
      .get({ port, host: "127.0.0.1", headers }, (response) => {
        /** @type {Buffer[]} */
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ response, body: Buffer.concat(chunks) }),
        );
      })
      .on("error", reject);
  });
}

test("titles each page and describes it to link previews", async (t) => {
  const home = (await fetchPage(t, "/")).body.toString();
  const table = (await fetchPage(t, "/cash/abc")).body.toString();

  assert.match(
    home,
    /<title>Pluton Poker: play Texas Hold&#39;em with friends online<\/title>/,
  );
  assert.match(
    home,
    /<link rel="canonical" href="https:\/\/plutonpoker.com\/"/,
  );
  assert.match(table, /<title>Cash game \| Pluton Poker<\/title>/);
  assert.match(
    table,
    /<meta property="og:description" content="You&#39;re invited to a Texas Hold&#39;em cash game\./,
  );
});

for (const [pathname, title] of [
  ["/mtt/abc/tables/def", "Poker tournament"],
  ["/history/abc/2", "Hand history"],
  ["/players/abc", "Player profile"],
]) {
  test(`titles ${pathname} as ${title}`, async (t) => {
    const { body } = await fetchPage(t, pathname);

    assert.match(body.toString(), new RegExp(`<title>${title} \\|`));
  });
}

test("keeps game and player pages out of search results", async (t) => {
  const noindex = /<meta name="robots" content="noindex" \/>/;
  /** @param {string} pathname */
  const page = async (pathname) =>
    (await fetchPage(t, pathname)).body.toString();

  assert.doesNotMatch(await page("/mtt"), noindex);
  for (const pathname of [
    "/cash/abc",
    "/mtt/abc",
    "/history/abc/2",
    "/players/abc",
  ]) {
    assert.match(await page(pathname), noindex, pathname);
  }
});

test("previews every page with a large picture of a table", async (t) => {
  const { body } = await fetchPage(t, "/learn");
  const imageUrl = body
    .toString()
    .match(/<meta property="og:image" content="(.+?)"/)?.[1];

  assert.equal(imageUrl, "https://plutonpoker.com/link-preview.png");
  assert.equal(
    getFilePath("/link-preview.png"),
    "src/frontend/link-preview.png",
  );
  assert.match(
    body.toString(),
    /<meta name="twitter:card" content="summary_large_image" \/>/,
  );
});

test("loads scripts and styles from the current version's URLs", async (t) => {
  const page = (await fetchPage(t, "/")).body.toString();
  const versionedUrls = [...page.matchAll(/"(\/v\/[^"]+)"/g)].map(
    ([, url]) => url,
  );

  assert.ok(versionedUrls.includes(`/v/${ASSET_VERSION}/src/frontend/app.js`));
  assert.ok(versionedUrls.includes(`/v/${ASSET_VERSION}/app.css`));
  assert.ok(
    versionedUrls.includes(`/v/${ASSET_VERSION}/node_modules/lit/index.js`),
  );
  for (const url of versionedUrls.filter((url) => !url.endsWith("/"))) {
    assert.equal(
      findStaticFile(url)?.cacheControl,
      "public, max-age=604800, immutable",
      url,
    );
  }
});

test("preloads each font at the URL its stylesheet asks for", async (t) => {
  const page = (await fetchPage(t, "/")).body.toString();
  const preloads = [...page.matchAll(/href="([^"]+\.woff2)"/g)].map(
    ([, url]) => url,
  );
  const stylesheet = fs.readFileSync("src/frontend/base.css", "utf8");
  const fonts = [...stylesheet.matchAll(/url\("\.\/(fonts\/[^"]+)"\)/g)].map(
    ([, path]) => `/v/${ASSET_VERSION}/${path}`,
  );

  assert.deepEqual(preloads, fonts);
});

test("asks for every module the app imports at once, after the import map", async (t) => {
  const page = (await fetchPage(t, "/")).body.toString();
  const preloads = [
    ...page.matchAll(/<link rel="modulepreload" href="([^"]+)"/g),
  ].map(([, url]) => url);
  const root = `/v/${ASSET_VERSION}`;

  assert.ok(preloads.includes(`${root}/src/frontend/app-shell.js`));
  assert.ok(preloads.includes(`${root}/src/shared/routes.js`));
  assert.ok(preloads.includes(`${root}/node_modules/lit-html/lit-html.js`));
  assert.ok(!preloads.includes(`${root}/src/frontend/avatar-maker.js`));
  assert.ok(
    page.indexOf("modulepreload") > page.indexOf('<script type="importmap">'),
  );
});

test("escapes the page's title", async (t) => {
  const { body } = await fetchPage(t, "/sitngo/abc");

  assert.match(body.toString(), /<title>Sit &amp; Go \| Pluton Poker<\/title>/);
});

test("has the browser check for a newer page on every visit", async (t) => {
  const { response } = await fetchPage(t, "/about");

  assert.equal(response.headers["cache-control"], "no-cache");
});

test("answers 304 when the browser already has the page", async (t) => {
  const first = await fetchPage(t, "/about");

  const second = await fetchPage(t, "/about", {
    "if-none-match": String(first.response.headers.etag),
  });

  assert.equal(second.response.statusCode, 304);
});

test("compresses the page for browsers that accept gzip", async (t) => {
  const { response, body } = await fetchPage(t, "/about", {
    "accept-encoding": "gzip, br",
  });

  assert.equal(response.headers["content-encoding"], "gzip");
  assert.match(gunzipSync(body).toString(), /<title>About \| Pluton Poker/);
});
