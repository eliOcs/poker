import { createHash } from "crypto";
import * as fs from "fs";
import path from "path";
import stream from "stream";
import zlib from "zlib";
import * as logger from "./logger.js";

/**
 * Recursively collects all .js files from a directory
 * @param {string} dir
 * @param {string} baseUrl
 * @returns {Record<string, string>}
 */
export function collectJsFiles(dir, baseUrl) {
  /** @type {Record<string, string>} */
  const files = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const filePath = path.join(dir, entry.name);
    const urlPath = baseUrl + "/" + entry.name;
    if (entry.isDirectory()) {
      Object.assign(files, collectJsFiles(filePath, urlPath));
    } else if (entry.name.endsWith(".js")) {
      files[urlPath] = filePath;
    }
  }
  return files;
}

/**
 * Recursively collects browser assets from a directory.
 * @param {string} dir
 * @param {string} baseUrl
 * @returns {Record<string, string>}
 */
export function collectStaticFiles(dir, baseUrl) {
  /** @type {Record<string, string>} */
  const files = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const filePath = path.join(dir, entry.name);
    const urlPath = baseUrl + "/" + entry.name;
    if (entry.isDirectory()) {
      Object.assign(files, collectStaticFiles(filePath, urlPath));
    } else if (path.extname(entry.name) in mimeTypes) {
      files[urlPath] = filePath;
    }
  }
  return files;
}

/** @type {Record<string, string>} */
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

// index.html is a template the server fills in for each page (page-html.js).
const staticFiles = Object.fromEntries(
  Object.entries(collectStaticFiles("src/frontend", "")).filter(
    ([url]) => url !== "/index.html",
  ),
);

// Source JS entry paths (used by module script loading from /src/frontend/*).
const frontendSourceFiles = collectJsFiles("src/frontend", "/src/frontend");

// Shared JS modules exposed to the browser.
const sharedFiles = collectJsFiles("src/shared", "/src/shared");

/**
 * Builds a map of node_modules files for Lit packages
 * @returns {Record<string, string>}
 */
export function buildNodeModulesMap() {
  return {
    ...collectJsFiles("node_modules/lit", "/node_modules/lit"),
    ...collectJsFiles("node_modules/lit-html", "/node_modules/lit-html"),
    ...collectJsFiles("node_modules/lit-element", "/node_modules/lit-element"),
    ...collectJsFiles(
      "node_modules/@lit/reactive-element",
      "/node_modules/@lit/reactive-element",
    ),
    ...collectJsFiles("node_modules/@lit/task", "/node_modules/@lit/task"),
  };
}

const nodeModulesFiles = buildNodeModulesMap();

/**
 * Gets the file path for a URL, or undefined if not found
 * @param {string} url
 * @returns {string | undefined}
 */
export function getFilePath(url) {
  return (
    staticFiles[url] ??
    frontendSourceFiles[url] ??
    sharedFiles[url] ??
    nodeModulesFiles[url]
  );
}

// PNG, WebP and WOFF2 are compressed already: gzip makes them larger.
/**
 * Identifies the browser's files as they are now, so that a deploy that
 * changes any of them moves every page to new URLs.
 */
export const ASSET_VERSION = hashFiles([
  ...Object.values(staticFiles),
  ...Object.values(frontendSourceFiles),
  ...Object.values(sharedFiles),
  ...Object.values(nodeModulesFiles),
]);

/** @param {string[]} filePaths */
function hashFiles(filePaths) {
  const hash = createHash("sha256");
  for (const filePath of filePaths.toSorted()) {
    hash.update(filePath).update(fs.readFileSync(filePath));
  }
  return hash.digest("base64url").slice(0, 16);
}

const VERSIONED_PATH = /^\/v\/([^/]+)(\/.*)$/;

/**
 * Finds the file a URL serves, and how long a browser may keep it. Files at
 * the current version's URLs never change, so browsers keep them for a week.
 * An older version's URL still serves the current file, for a page loaded
 * before a deploy, but browsers must not keep it under that URL.
 * @param {string} pathname
 * @returns {{ filePath: string, cacheControl: string }|undefined}
 */
export function findStaticFile(pathname) {
  const versioned = VERSIONED_PATH.exec(pathname);
  const filePath = getFilePath(versioned?.[2] ?? pathname);
  if (!filePath) return;
  if (!versioned) return { filePath, cacheControl: "public, max-age=86400" };
  return {
    filePath,
    cacheControl:
      versioned[1] === ASSET_VERSION
        ? "public, max-age=604800, immutable"
        : "no-cache",
  };
}

/**
 * Points a page's references to modules, stylesheets and fonts at the current
 * version, so everything they load relative to themselves follows, and a
 * preloaded font has the URL its stylesheet asks for.
 * @param {string} html
 */
export function versionAssetUrls(html) {
  return html.replaceAll(
    /"\/(?=src\/|node_modules\/|fonts\/|app\.css")/g,
    `"/v/${ASSET_VERSION}/`,
  );
}

const compressibleTypes = new Set([
  ".html",
  ".js",
  ".css",
  ".json",
  ".ico",
  ".txt",
  ".xml",
]);

/**
 * @param {import("http").IncomingMessage} req
 * @param {import("http").ServerResponse} res
 * @param {string} filePath
 * @param {string} cacheControl
 */
export async function respondWithFile(req, res, filePath, cacheControl) {
  const ext = path.extname(filePath);
  const contentType = mimeTypes[ext];
  /** @type {Record<string, string>} */
  const headers = {
    "content-type": contentType ?? "application/octet-stream",
  };

  const stat = await fs.promises.stat(filePath);
  if (res.destroyed) return;

  const etag = `"${stat.mtimeMs.toString(36)}"`;
  headers["etag"] = etag;
  headers["cache-control"] = cacheControl;
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304);
    res.end();
    return;
  }

  const acceptEncoding = req.headers["accept-encoding"] ?? "";
  const useGzip = compressibleTypes.has(ext) && acceptEncoding.includes("gzip");

  if (useGzip) {
    headers["content-encoding"] = "gzip";
    headers["vary"] = "Accept-Encoding";
  }

  res.writeHead(200, headers);
  const transforms = useGzip ? [zlib.createGzip()] : [];

  stream.pipeline(
    [fs.createReadStream(filePath), ...transforms, res],
    (error) => {
      if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") {
        logger.warn("static_file_failed", { filePath, error: error.message });
      }
    },
  );
}
