import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { renderPageMetaTags } from "./page-meta-tags.js";

/**
 * Serves the single-page app with the title and description of the page at
 * the request's path.
 * @param {import("http").IncomingMessage} req
 * @param {import("http").ServerResponse} res
 * @param {string} pathname
 * @param {import("../shared/page-meta.js").PageMeta} [meta]
 */
export async function respondWithPage(req, res, pathname, meta) {
  const template = await readFile("src/frontend/index.html", "utf8");
  respondWithHtml(
    req,
    res,
    template.replace("<!-- page meta -->", renderPageMetaTags(pathname, meta)),
  );
}

/**
 * Serves a page's HTML, compressed when the browser accepts it, and lets the
 * browser keep it for a day, checking back by its hash.
 * @param {import("http").IncomingMessage} req
 * @param {import("http").ServerResponse} res
 * @param {string} html
 */
export function respondWithHtml(req, res, html) {
  const etag = `"${createHash("sha1").update(html).digest("base64url")}"`;
  const headers = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "public, max-age=86400",
    etag,
    vary: "Accept-Encoding",
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (req.headers["accept-encoding"]?.includes("gzip")) {
    res.writeHead(200, { ...headers, "content-encoding": "gzip" });
    res.end(gzipSync(html));
    return;
  }
  res.writeHead(200, headers);
  res.end(html);
}
