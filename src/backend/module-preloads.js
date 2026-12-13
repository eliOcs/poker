const IMPORT_SPECIFIER = /\b(?:from|import)\s*["']([^"']+)["']/g;

/**
 * Every module an entry module imports statically, directly or through
 * others. Listed in the page, the browser fetches them all at once instead
 * of discovering them one level of imports at a time.
 * @param {string} entryUrl
 * @param {Record<string, string>} importMap - the page's "imports"
 * @param {(url: string) => string|undefined} readModule - its source, if served
 * @returns {string[]}
 */
export function listStaticImports(entryUrl, importMap, readModule) {
  /** @type {Set<string>} */
  const found = new Set();
  const pending = [entryUrl];
  for (let url = pending.pop(); url !== undefined; url = pending.pop()) {
    const source = found.has(url) ? undefined : readModule(url);
    if (source === undefined) continue;
    found.add(url);
    for (const [, specifier] of source.matchAll(IMPORT_SPECIFIER)) {
      pending.push(resolveSpecifier(String(specifier), url, importMap));
    }
  }
  return [...found];
}

/**
 * @param {string} specifier
 * @param {string} parentUrl
 * @param {Record<string, string>} importMap
 */
function resolveSpecifier(specifier, parentUrl, importMap) {
  if (/^\.{0,2}\//.test(specifier)) {
    return new URL(specifier, `http://localhost${parentUrl}`).pathname;
  }
  const prefix = Object.keys(importMap).find(
    (key) =>
      key === specifier || (key.endsWith("/") && specifier.startsWith(key)),
  );
  if (prefix === undefined) return specifier;
  return importMap[prefix] + specifier.slice(prefix.length);
}
