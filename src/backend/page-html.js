import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { listStaticImports } from "./module-preloads.js";
import { renderPageMetaTags } from "./page-meta-tags.js";
import { getFilePath, versionAssetUrls } from "./static-files.js";

const TEMPLATE_PATH = "src/frontend/index.html";
const ENTRY_SCRIPT = /<script type="module" src="([^"]+)"><\/script>/;

/**
 * Preload links for every module the page's entry script imports, read once
 * like the version of the files they point to.
 * @param {string} template
 */
function renderModulePreloads(template) {
  const importMap = JSON.parse(
    /** @type {string} */ (
      /<script type="importmap">([\s\S]*?)<\/script>/.exec(template)?.[1]
    ),
  ).imports;
  const entryUrl = /** @type {string} */ (ENTRY_SCRIPT.exec(template)?.[1]);
  return listStaticImports(entryUrl, importMap, (url) => {
    const filePath = getFilePath(url);
    return filePath && readFileSync(filePath, "utf8");
  })
    .map((url) => `<link rel="modulepreload" href="${url}" />`)
    .join("\n    ");
}

const MODULE_PRELOADS = renderModulePreloads(
  readFileSync(TEMPLATE_PATH, "utf8"),
);

/**
 * Serves the single-page app with the title and description of the page at
 * the request's path.
 * @param {import("http").IncomingMessage} req
 * @param {import("http").ServerResponse} res
 * @param {string} pathname
 * @param {import("../shared/page-meta.js").PageMeta} [meta]
 */
export async function respondWithPage(req, res, pathname, meta) {
  const template = await readFile(TEMPLATE_PATH, "utf8");
  const html = versionAssetUrls(
    template.replace(ENTRY_SCRIPT, `${MODULE_PRELOADS}\n    $&`),
  ).replace("<!-- page meta -->", renderPageMetaTags(pathname, meta));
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
