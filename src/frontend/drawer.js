import { html } from "lit";
import { getHistoryPath } from "../shared/routes.js";
import { ICONS } from "./icons.js";
import {
  renderHistoryItem,
  renderMttNavigationDrawer,
} from "./mtt-navigation-drawer.js";
import "./navigation-drawer.js";
import * as GameModals from "./game-modal-actions.js";

/** @typedef {import("./index.js").Game} Game */

const iconRankings = html`<svg viewBox="0 0 24 24">
  <rect x="6" y="3" width="12" height="2" />
  <rect x="6" y="3" width="2" height="12" />
  <rect x="16" y="3" width="2" height="12" />
  <rect x="16" y="5" width="6" height="2" />
  <rect x="2" y="5" width="6" height="2" />
  <rect x="2" y="7" width="2" height="4" />
  <rect x="4" y="11" width="2" height="2" />
  <rect x="18" y="11" width="2" height="2" />
  <rect x="20" y="7" width="2" height="4" />
  <rect x="8" y="15" width="8" height="2" />
  <rect x="11" y="17" width="2" height="4" />
  <rect x="9" y="19" width="6" height="2" />
</svg>`;

const iconCopyLink = html`<svg viewBox="0 0 24 24">
  <rect x="4" y="6" width="7" height="2" />
  <rect x="4" y="16" width="7" height="2" />
  <rect x="2" y="8" width="2" height="8" />
  <rect x="13" y="6" width="7" height="2" />
  <rect x="13" y="16" width="7" height="2" />
  <rect x="20" y="8" width="2" height="8" />
  <rect x="7" y="11" width="10" height="2" />
</svg>`;

const iconShare = html`<svg viewBox="0 0 24 24">
  <path d="M11 5H5v2h6V5z" />
  <path d="M5 7H3v12h2V7z" />
  <path d="M17 19H5v2h12v-2z" />
  <path d="M19 13h-2v6h2v-6z" />
  <path d="M11 13H9v2h2v-2z" />
  <path d="M13 11h-2v2h2v-2z" />
  <path d="M15 9h-2v2h2V9z" />
  <path d="M17 7h-2v2h2V7z" />
  <path d="M19 5h-2v2h2V5z" />
  <path d="M21 3h-2v8h2V3z" />
  <path d="M21 3h-8v2h8V3z" />
</svg>`;

const iconSitOut = html`<svg viewBox="0 0 24 24">
  <rect x="8" y="11" width="12" height="2" />
  <rect x="16" y="9" width="2" height="2" />
  <rect x="14" y="7" width="2" height="10" />
  <rect x="16" y="13" width="2" height="2" />
  <rect x="4" y="2" width="16" height="2" />
  <rect x="4" y="20" width="16" height="2" />
  <rect x="4" y="4" width="2" height="16" />
  <rect x="18" y="4" width="2" height="3" />
  <rect x="18" y="17" width="2" height="3" />
</svg>`;

function canShare() {
  return typeof navigator.share === "function";
}

/**
 * @param {Game} game
 * @param {() => unknown} action
 */
function handleDrawerAction(game, action) {
  return () => {
    game.closeMobileDrawer();
    void action();
  };
}

/**
 * @param {Game} game
 * @param {{ label: string, active?: boolean, onClick: () => void }} options
 */
function renderSeatButton(game, { label, active = false, onClick }) {
  return html`<button
    type="button"
    class="${active ? "active" : ""} ${game.actionPending ? "button--held" : ""}"
    ?disabled=${game.actionPending}
    @click=${handleDrawerAction(game, onClick)}
  >
    ${iconSitOut} ${label}
  </button>`;
}

/** @param {Game} game */
function renderSitOutButton(game) {
  const toggleSitOut = () => {
    game.toggleSitOut();
  };
  switch (game._getSitOutState()) {
    case "active":
      return renderSeatButton(game, {
        label: "Sit Out",
        onClick: toggleSitOut,
      });
    case "pendingSitOut":
      return renderSeatButton(game, {
        label: "Sitting Out",
        active: true,
        onClick: toggleSitOut,
      });
    case "sittingOut": {
      const canLeave = !game.game?.tournament || game.game.handNumber === 0;
      if (!canLeave) return "";
      return renderSeatButton(game, {
        label: "Leave",
        onClick: () => {
          game.leaveTable();
        },
      });
    }
    default:
      return "";
  }
}

/** @param {Game} game */
function getRecordedHistoryPath(game) {
  return game.gameId && game.hasRecordedHands()
    ? getHistoryPath(game.gameId)
    : undefined;
}

/** @param {Game} game */
function renderMttDrawer(game) {
  const activeTables =
    game.mttTournament?.tables.filter((table) => !table.closed) ?? [];
  return renderMttNavigationDrawer({
    open: game._drawerOpen,
    onToggle: () => {
      game.toggleDrawer();
    },
    user: game.user,
    onOpenLobby: handleDrawerAction(game, () => {
      game.openTournamentLobby();
    }),
    tableItems: activeTables.map((table) => ({
      label: table.tableName,
      active: table.tableId === game.gameId,
      isCurrentPlayerTable:
        table.tableId === game.mttTournament?.currentPlayer.tableId,
      onOpen: handleDrawerAction(game, () => {
        game.openTournamentTable(table.tableId);
      }),
    })),
    showHistory: true,
    historyPath: getRecordedHistoryPath(game),
    onOpenLevels: handleDrawerAction(game, () => {
      GameModals.openTournamentLevels(game);
    }),
    onCopyLink: handleDrawerAction(game, () => game.copyGameLink()),
    copied: game._copied,
    onShare: canShare()
      ? handleDrawerAction(game, () => game.shareGameLink())
      : undefined,
    extraMainItems: [renderSitOutButton(game)],
    onOpenSettings: handleDrawerAction(game, () => {
      GameModals.openSettings(game);
    }),
    onOpenSignIn: handleDrawerAction(game, () => {
      GameModals.openSignIn(game);
    }),
    onOpenSignUp: handleDrawerAction(game, () => {
      GameModals.openSignUp(game);
    }),
  });
}

/**
 * Rankings and history open once a hand has been played.
 * @param {Game} game
 */
function renderRecordItems(game) {
  const hasRecordedHands = game.hasRecordedHands();
  return html`
    <button
      type="button"
      ?disabled=${!hasRecordedHands}
      @click=${handleDrawerAction(game, () => {
        GameModals.openRanking(game);
      })}
    >
      ${iconRankings} Rankings
    </button>
    ${renderHistoryItem(getRecordedHistoryPath(game))}
  `;
}

/** @param {Game} game */
function renderCashDrawer(game) {
  const mainItems = html`
    ${renderRecordItems(game)}
    ${
      game.game?.tournament
        ? html`<button
            type="button"
            @click=${handleDrawerAction(game, () => {
              GameModals.openTournamentLevels(game);
            })}
          >
            ${ICONS.levels} Levels
          </button>`
        : ""
    }
    ${renderSitOutButton(game)}
    <button
      type="button"
      @click=${handleDrawerAction(game, () => game.copyGameLink())}
    >
      ${iconCopyLink} ${game._copied ? "Copied!" : "Copy Link"}
    </button>
    ${
      canShare()
        ? html`<button
            type="button"
            @click=${handleDrawerAction(game, () => game.shareGameLink())}
          >
            ${iconShare} Share
          </button>`
        : ""
    }
  `;
  return renderTableDrawer(game, mainItems);
}

/**
 * @param {Game} game
 * @param {import("lit").TemplateResult} mainItems
 */
function renderTableDrawer(game, mainItems) {
  const signedInUser = game.user?.email ? game.user : undefined;
  const footerItems = html`
    ${
      signedInUser
        ? html`<a
            class="drawer-account"
            href=${`/players/${signedInUser.id}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            ${ICONS.signIn} Profile
          </a>`
        : html`<button
              type="button"
              class="drawer-primary"
              @click=${handleDrawerAction(game, () => {
                GameModals.openSignUp(game);
              })}
            >
              ${ICONS.signUp} Sign up</button
            ><button
              type="button"
              class="drawer-entry"
              @click=${handleDrawerAction(game, () => {
                GameModals.openSignIn(game);
              })}
            >
              ${ICONS.signIn} Sign in
            </button>`
    }
    <button
      type="button"
      @click=${handleDrawerAction(game, () => {
        GameModals.openSettings(game);
      })}
    >
      ${ICONS.settings} Settings
    </button>
  `;

  return html`<phg-navigation-drawer
    ?open=${game._drawerOpen}
    .mainItems=${mainItems}
    .footerItems=${footerItems}
    @drawer-toggle=${() => {
      game.toggleDrawer();
    }}
  ></phg-navigation-drawer>`;
}

/**
 * A bot table is private, so it offers no invite links. With no clock there
 * is nothing to sit out from: leaving ends the table.
 * @param {Game} game
 */
function renderBotsDrawer(game) {
  return renderTableDrawer(
    game,
    html`
      ${renderRecordItems(game)}
      <button
        type="button"
        @click=${handleDrawerAction(game, () => game.leaveBotTable())}
      >
        ${iconSitOut} Leave table
      </button>
    `,
  );
}

/** @param {Game} game */
export function renderDrawer(game) {
  if (game.gameKind === "mtt") {
    return renderMttDrawer(game);
  }
  if (game.gameKind === "bots") {
    return renderBotsDrawer(game);
  }
  return renderCashDrawer(game);
}
