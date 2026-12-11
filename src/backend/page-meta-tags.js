import { getPageMeta } from "../shared/page-meta.js";
import { escapeHtml } from "./escape-html.js";

const SITE_URL = "https://plutonpoker.com";
/** @type {import("../shared/page-meta.js").PageImage} */
const SITE_IMAGE = {
  path: "/link-preview.png",
  alt: "A six-player Texas Hold'em table at showdown on Pluton Poker",
};

/**
 * Crawlers and link previews read these tags without running the app, so the
 * server writes them for each page.
 * @param {string} pathname
 * @param {import("../shared/page-meta.js").PageMeta} [meta] - What only the server knows about the page, such as a player's results
 * @returns {string}
 */
export function renderPageMetaTags(pathname, meta = getPageMeta(pathname)) {
  const { title, description, noindex, image = SITE_IMAGE } = meta;
  const pageTitle = escapeHtml(title);
  const pageDescription = escapeHtml(description);
  const url = escapeHtml(`${SITE_URL}${pathname}`);
  const imageUrl = escapeHtml(`${SITE_URL}${image.path}`);
  const robots = noindex
    ? `\n    <meta name="robots" content="noindex" />`
    : "";
  return `<title>${pageTitle}</title>
    <meta name="description" content="${pageDescription}" />${robots}
    <link rel="canonical" href="${url}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Pluton Poker" />
    <meta property="og:title" content="${pageTitle}" />
    <meta property="og:description" content="${pageDescription}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:image" content="${imageUrl}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${escapeHtml(image.alt)}" />
    <meta name="twitter:card" content="summary_large_image" />`;
}
