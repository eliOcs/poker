// Modules live under /src/frontend/, two levels below the app's root.
const appRoot = new URL("../../", import.meta.url);

/**
 * The URL of a file the app serves, from the same root as this module.
 * @param {string} path - from the app's root, starting with "/"
 */
export function assetUrl(path) {
  return new URL(`.${path}`, appRoot).href;
}
