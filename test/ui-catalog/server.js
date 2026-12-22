/**
 * UI Catalog Server
 *
 * Minimal HTTP server for serving the UI catalog.
 * Reuses static file serving logic from the main backend.
 */

import * as http from "node:http";
import * as fs from "node:fs";
import {
  respondWithFile,
  buildNodeModulesMap,
} from "../../src/backend/static-files.js";
import { getCatalogAvatar } from "./avatar-fixtures.js";
import { LINK_PREVIEW_PAGES } from "./link-preview-pages.js";
import { renderProfilePreviewImage } from "../../src/backend/profile-preview-image.js";
import { renderHandPreviewImage } from "../../src/backend/hand-preview-image.js";

const PORT = process.env.UI_CATALOG_PORT || 8445;

// Build the node_modules file map (reusing logic from static-files.js)
const nodeModulesFiles = buildNodeModulesMap();

// Route mapping
const routes = {
  "/": "test/ui-catalog/index.html",
  "/test.html": "test/ui-catalog/test.html",
  "/test-cases.js": "test/ui-catalog/test-cases.js",
  "/test-page.js": "test/ui-catalog/test-page.js",
  "/catalog-index.js": "test/ui-catalog/catalog-index.js",
  "/test-cases-history.js": "test/ui-catalog/test-cases-history.js",
  "/test-cases/history-side-pots.js":
    "test/ui-catalog/test-cases/history-side-pots.js",
  "/test-cases/history-extended.js":
    "test/ui-catalog/test-cases/history-extended.js",
  "/test-cases-email.js": "test/ui-catalog/test-cases-email.js",
  "/test-cases-link-preview.js": "test/ui-catalog/test-cases-link-preview.js",
  "/link-preview-pages.js": "test/ui-catalog/link-preview-pages.js",
  "/test-cases/game-helpers.js": "test/ui-catalog/test-cases/game-helpers.js",
  "/test-cases/game-special.js": "test/ui-catalog/test-cases/game-special.js",
  "/test-cases/card-choice.js": "test/ui-catalog/test-cases/card-choice.js",
  "/test-cases/table-sizes.js": "test/ui-catalog/test-cases/table-sizes.js",
  "/test-cases/game-bots.js": "test/ui-catalog/test-cases/game-bots.js",
  "/test-cases/action-panel.js": "test/ui-catalog/test-cases/action-panel.js",
  "/test-cases/game-chat.js": "test/ui-catalog/test-cases/game-chat.js",
  "/test-cases/mtt-lobby.js": "test/ui-catalog/test-cases/mtt-lobby.js",
  "/test-cases/mtt-lobby-fixtures.js":
    "test/ui-catalog/test-cases/mtt-lobby-fixtures.js",
  "/test-cases/mtt-lobby-late-registration.js":
    "test/ui-catalog/test-cases/mtt-lobby-late-registration.js",
  "/fixtures.js": "test/frontend/fixtures/index.js",
  "/history.js": "test/frontend/fixtures/history.js",
  "/history-hands.js": "test/frontend/fixtures/history-hands.js",
  "/catalog-history-hands.js":
    "test/frontend/fixtures/catalog-history-hands.js",
  "/logo.png": "src/frontend/logo.png",
  "/logo.webp": "src/frontend/logo.webp",
  "/link-preview.png": "src/frontend/link-preview.png",
  "/app.css": "src/frontend/app.css",
  "/base.css": "src/frontend/base.css",
  "/styles/learn.css": "src/frontend/styles/learn.css",
  "/styles/opponent-range.css": "src/frontend/styles/opponent-range.css",
  "/styles/strategy-chart.css": "src/frontend/styles/strategy-chart.css",
  "/styles/learn-modes.css": "src/frontend/styles/learn-modes.css",
  "/styles/learn-chapter.css": "src/frontend/styles/learn-chapter.css",
  "/styles/controls.css": "src/frontend/styles/controls.css",
  "/styles/table-layout.css": "src/frontend/styles/table-layout.css",
  "/styles/shell.css": "src/frontend/styles/shell.css",
  "/styles/application.css": "src/frontend/styles/application.css",
  "/styles/pages.css": "src/frontend/styles/pages.css",
  "/styles/mtt-lobby.css": "src/frontend/styles/mtt-lobby.css",
  "/styles/player-profile.css": "src/frontend/styles/player-profile.css",
  "/styles/history.css": "src/frontend/styles/history.css",
  "/styles/game.css": "src/frontend/styles/game.css",
  "/styles/game-info-bar.css": "src/frontend/styles/game-info-bar.css",
  "/styles/board.css": "src/frontend/styles/board.css",
  "/styles/seat.css": "src/frontend/styles/seat.css",
  "/styles/card.css": "src/frontend/styles/card.css",
  "/styles/chips.css": "src/frontend/styles/chips.css",
  "/styles/action-panel.css": "src/frontend/styles/action-panel.css",
  "/styles/table-chat.css": "src/frontend/styles/table-chat.css",
  "/styles/talk-buttons.css": "src/frontend/styles/talk-buttons.css",
  "/styles/currency-slider.css": "src/frontend/styles/currency-slider.css",
  "/styles/ranking-panel.css": "src/frontend/styles/ranking-panel.css",
  "/styles/hand-rankings-panel.css":
    "src/frontend/styles/hand-rankings-panel.css",
  "/styles/tournament-levels-panel.css":
    "src/frontend/styles/tournament-levels-panel.css",
  "/styles/edit-label.css": "src/frontend/styles/edit-label.css",
  "/styles/avatar-maker.css": "src/frontend/styles/avatar-maker.css",
  "/styles/avatar.css": "src/frontend/styles/avatar.css",
  "/fonts/press-start-2p.woff2": "src/frontend/fonts/press-start-2p.woff2",
  "/fonts/vt323.woff2": "src/frontend/fonts/vt323.woff2",
  "/about": "src/frontend/index.html",
  "/help": "src/frontend/index.html",
  "/help/host-a-home-game": "src/frontend/index.html",
  "/help/how-to-play-texas-holdem": "src/frontend/index.html",
  "/help/poker-hand-rankings": "src/frontend/index.html",
  "/help/poker-betting-rules": "src/frontend/index.html",
  "/help/no-limit-holdem-betting": "src/frontend/index.html",
  "/avatar": "src/frontend/index.html",
  "/learn": "src/frontend/index.html",
  "/learn/how-a-hand-works": "src/frontend/index.html",
  "/release-notes": "src/frontend/index.html",
};

// Handle requests
function handleRequest(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;
  console.log(`[REQ] ${pathname}`);

  if (respondWithPlayerData(res, pathname)) return;

  // Check static routes
  if (routes[pathname]) {
    console.log(`[200] ${pathname} -> ${routes[pathname]}`);
    respondWithFile(req, res, routes[pathname], "no-cache");
    return;
  }

  if (pathname.startsWith("/assets/")) {
    const filePath = `src/frontend${pathname}`;
    if (fs.existsSync(filePath)) {
      console.log(`[200] ${pathname} -> ${filePath}`);
      respondWithFile(req, res, filePath, "no-cache");
      return;
    }
  }

  // Serve frontend and shared source files
  if (
    pathname.startsWith("/src/backend/") ||
    pathname.startsWith("/src/frontend/") ||
    pathname.startsWith("/src/shared/")
  ) {
    const filePath = pathname.slice(1); // Remove leading /
    if (fs.existsSync(filePath)) {
      console.log(`[200] ${pathname} -> ${filePath}`);
      respondWithFile(req, res, filePath, "no-cache");
      return;
    }
  }

  // Serve node_modules (Lit)
  if (nodeModulesFiles[pathname]) {
    console.log(`[200] ${pathname} -> ${nodeModulesFiles[pathname]}`);
    respondWithFile(req, res, nodeModulesFiles[pathname], "no-cache");
    return;
  }

  // 404
  console.log(`[404] ${pathname}`);
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("Not found");
}

/**
 * Answers for a player's avatar or learn progress, or a page's preview
 * picture, as the server would, from catalog fixtures.
 * @param {http.ServerResponse} res
 * @param {string} pathname
 * @returns {boolean} whether the path was one of those
 */
function respondWithPlayerData(res, pathname) {
  const previewImageRoute = pathname.match(/^(\/.+)\/preview\.png$/);
  if (previewImageRoute) {
    void respondWithPreviewImage(res, previewImageRoute[1]);
    return true;
  }

  const avatarRoute = pathname.match(/^\/api\/players\/([^/]+)\/avatar$/);
  if (avatarRoute) {
    const playerId = decodeURIComponent(avatarRoute[1]);
    const avatar = getCatalogAvatar(playerId);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(avatar));
    return true;
  }

  if (pathname === "/api/learn/progress") {
    // The Learn page shows a finished chapter and, after it, the next stage.
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ finished: ["how-a-hand-works"] }));
    return true;
  }
  return false;
}

/**
 * Draws the preview picture of a catalog page as the server would.
 * @param {http.ServerResponse} res
 * @param {string} pagePath
 */
async function respondWithPreviewImage(res, pagePath) {
  const page = Object.values(LINK_PREVIEW_PAGES).find(
    (entry) =>
      typeof entry !== "string" &&
      ("profile" in entry || "hand" in entry) &&
      entry.pathname === pagePath,
  );
  if (!page) {
    res.writeHead(404);
    res.end();
    return;
  }
  /** @param {string} playerId */
  const avatarOf = (playerId) =>
    page.withoutAvatar ? undefined : getCatalogAvatar(playerId).avatar;
  const image =
    "hand" in page
      ? await renderHandPreviewImage(
          page.hand,
          avatarOf(page.hand.winners[0].id),
        )
      : await renderProfilePreviewImage(
          page.profile,
          avatarOf(page.profile.id),
        );
  res.writeHead(200, { "content-type": "image/png" });
  res.end(image);
}

// Start server
const server = http.createServer(handleRequest);

server.listen(PORT, () => {
  console.log(`UI Catalog server running at http://localhost:${PORT}`);
});
