/* global DOMParser */
import { html } from "lit";
import { renderPageMetaTags } from "/src/backend/page-meta-tags.js";
import {
  getHandMeta,
  getPlayerProfileMeta,
  getTableHistoryMeta,
  getTableMeta,
  getTournamentMeta,
} from "/src/shared/page-meta.js";
import { LINK_PREVIEW_PAGES } from "./link-preview-pages.js";

const MISSING_COLOR = "#d32f2f";

/**
 * The title, description and picture the server gives a page it knows.
 * @param {Exclude<(typeof LINK_PREVIEW_PAGES)[string], string>} page
 */
function readPageMeta(page) {
  if ("hand" in page) return getHandMeta(page.hand);
  if ("table" in page) return getTableMeta(page.table);
  if ("history" in page) return getTableHistoryMeta(page.history);
  if ("tournament" in page) {
    return getTournamentMeta(page.tournament, page.tableName);
  }
  return getPlayerProfileMeta(page.profile);
}

/**
 * Reads the tags the server writes for a page, as a chat app would.
 * @param {(typeof LINK_PREVIEW_PAGES)[string]} page
 */
function readPreviewTags(page) {
  const tags =
    typeof page === "string"
      ? renderPageMetaTags(page)
      : renderPageMetaTags(page.pathname, readPageMeta(page));
  const head = new DOMParser().parseFromString(
    `<head>${tags}</head>`,
    "text/html",
  );
  /** @param {string} property */
  const meta = (property) =>
    head
      .querySelector(`meta[property="${property}"], meta[name="${property}"]`)
      ?.getAttribute("content");
  return {
    card: meta("twitter:card"),
    siteName: meta("og:site_name"),
    title: meta("og:title"),
    description: meta("og:description"),
    url: meta("og:url"),
    image: meta("og:image"),
    imageAlt: meta("og:image:alt"),
  };
}

/**
 * @param {string|undefined} value
 * @param {string} tag
 */
function orMissing(value, tag) {
  return (
    value ?? html`<span style="color:${MISSING_COLOR};">missing ${tag}</span>`
  );
}

/**
 * A generic chat-app link preview built only from the page's tags, so the
 * catalog shows what someone receiving the link sees.
 * @param {(typeof LINK_PREVIEW_PAGES)[string]} page
 */
function linkPreview(page) {
  const tags = readPreviewTags(page);
  // The tags name the production image; the catalog serves the same file.
  const imageSrc = tags.image && new URL(tags.image).pathname;
  return html`
    <div
      class="link-preview"
      style="min-height:100vh;box-sizing:border-box;padding:32px 16px;background:#e9edef;font-family:sans-serif;"
    >
      <div
        style="max-width:520px;margin:0 auto;padding:8px;border-radius:12px;background:#fff;box-shadow:0 1px 3px rgb(0 0 0 / 20%);"
      >
        <div style="margin:4px 4px 8px;color:#027eb5;font-size:14px;">
          ${orMissing(tags.url, "og:url")}
        </div>
        <div
          style="overflow:hidden;border-radius:8px;background:#f0f2f5;color:#111b21;"
        >
          ${
            imageSrc
              ? html`<img
                  src=${imageSrc}
                  alt=${tags.imageAlt ?? ""}
                  style="display:block;width:100%;aspect-ratio:1200/630;object-fit:cover;"
                />`
              : orMissing(undefined, "og:image")
          }
          <div style="padding:10px 12px 12px;line-height:1.35;">
            <div style="color:#667781;font-size:12px;text-transform:uppercase;">
              ${orMissing(tags.siteName, "og:site_name")} ·
              ${orMissing(tags.card, "twitter:card")}
            </div>
            <div style="margin-top:4px;font-size:16px;font-weight:bold;">
              ${orMissing(tags.title, "og:title")}
            </div>
            <div style="margin-top:4px;color:#3b4a54;font-size:14px;">
              ${orMissing(tags.description, "og:description")}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export const LINK_PREVIEW_TEST_CASES = Object.fromEntries(
  Object.entries(LINK_PREVIEW_PAGES).map(([testCase, page]) => [
    testCase,
    () => linkPreview(page),
  ]),
);
