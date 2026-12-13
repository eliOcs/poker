import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { renderPageMetaTags } from "./page-meta-tags.js";
import { versionAssetUrls } from "./static-files.js";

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
  const html = versionAssetUrls(template).replace(
    "<!-- page meta -->",
    renderPageMetaTags(pathname, meta),
  );
  const etag = `"${createHash("sha1").update(html).digest("base64url")}"`;
  const headers = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-cache",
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
