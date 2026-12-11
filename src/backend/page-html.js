import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { getPageMeta } from "../shared/page-meta.js";

const SITE_URL = "https://plutonpoker.com";
const PREVIEW_IMAGE_URL = `${SITE_URL}/logo.png`;

const HTML_ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

/**
 * @param {string} text
 * @returns {string}
 */
function escapeHtml(text) {
  return text.replace(
    /[&<>"]/g,
    (char) => HTML_ESCAPES[/** @type {keyof typeof HTML_ESCAPES} */ (char)],
  );
}

/**
 * Crawlers and link previews read these tags without running the app, so the
 * server writes them for each page.
 * @param {string} pathname
 * @returns {string}
 */
function renderMetaTags(pathname) {
  const { title, description } = getPageMeta(pathname);
  const pageTitle = escapeHtml(title);
  const pageDescription = escapeHtml(description);
  const url = escapeHtml(`${SITE_URL}${pathname}`);
  return `<title>${pageTitle}</title>
    <meta name="description" content="${pageDescription}" />
    <link rel="canonical" href="${url}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Pluton Poker" />
    <meta property="og:title" content="${pageTitle}" />
    <meta property="og:description" content="${pageDescription}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:image" content="${PREVIEW_IMAGE_URL}" />
    <meta name="twitter:card" content="summary" />`;
}

/**
 * Serves the single-page app with the title and description of the page at
 * the request's path.
 * @param {import("http").IncomingMessage} req
 * @param {import("http").ServerResponse} res
 * @param {string} pathname
 */
export async function respondWithPage(req, res, pathname) {
  const template = await readFile("src/frontend/index.html", "utf8");
  const html = template.replace("<!-- page meta -->", renderMetaTags(pathname));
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
