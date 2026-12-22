import { html } from "lit";
import { renderProfileSettingsModal } from "./app-profile-settings.js";
import { applyAvatarDraft } from "./app-profile-actions.js";
import {
  renderProfileSignInModal,
  renderProfileSignUpModal,
} from "./app-sign-in-modal.js";
import { DEFAULT_AVATAR } from "./avatar-maker-data.js";
import { findHelpArticle } from "../shared/help-articles.js";
import { findLearnChapter } from "../shared/learn-chapters.js";
import {
  cancelHeldTraversal,
  closeAppModal,
  continueHeldTraversal,
  openAppModal,
} from "./app-navigation.js";
import { renderModal } from "./modal.js";
import { isOwnTurn } from "./app-websocket.js";
import { dismissToast } from "./app-toasts.js";

/** @typedef {import('./app.js').App} App */

/**
 * Pages away from the table keep its connection, so a player there sees when
 * it is their turn until they act or the turn passes. That toast follows the
 * game state, so it cannot be dismissed and does not expire.
 * @param {App} app
 * @param {boolean} awayFromTable
 */
export function renderToastStack(app, awayFromTable) {
  /** @type {import('./toasts.js').Toast[]} */
  const turnToasts =
    awayFromTable && app.game && isOwnTurn(app.game)
      ? [
          {
            message: "Your turn to act",
            variant: "warning",
            // A game view arrives only over the socket of the active game.
            action: {
              label: "Back to table",
              href: /** @type {string} */ (app._activeGamePath),
            },
          },
        ]
      : [];
  return html`<phg-toasts
    .toasts=${[...turnToasts, ...app.toasts]}
    @dismiss=${(/** @type {CustomEvent} */ event) => {
      dismissToast(app, event.detail);
    }}
  ></phg-toasts>`;
}

/**
 * @param {App} app
 */
export function renderLeaveTableModal(app) {
  /** @type {string|undefined} */
  const destinationKey = app._heldTraversalKey;
  if (destinationKey === undefined) return "";
  const stay = () => {
    cancelHeldTraversal(app);
  };
  return renderModal(
    "Leave the table?",
    stay,
    html`<div class="leave-table-content">
      <p>You are still playing at this table.</p>
      <div class="buttons">
        <button
          type="button"
          class="button button--danger"
          @click=${() => {
            void continueHeldTraversal(app, destinationKey);
          }}
        >
          Leave
        </button>
        <button
          type="button"
          class="button button--action"
          autofocus
          @click=${stay}
        >
          Stay
        </button>
      </div>
    </div>`,
  );
}

/**
 * @param {App} app
 * @param {{ kind: "cash"|"sitngo"|"bots"|"mtt_table", tableId: string, tournamentId?: string }} liveRoute
 */
export function renderGameView(app, liveRoute) {
  const gameKind = liveRoute.kind === "mtt_table" ? "mtt" : liveRoute.kind;
  return html`<phg-game
      .gameId=${liveRoute.tableId}
      .gameKind=${gameKind}
      .tournamentId=${
        "tournamentId" in liveRoute ? liveRoute.tournamentId : undefined
      }
      .mttTournament=${
        liveRoute.kind === "mtt_table" ? app._mttView : undefined
      }
      .tournamentFinishPosition=${app._mttView?.currentPlayer.finishPosition}
      .connectionStatus=${app.gameConnectionStatus}
      .actionPending=${
        !!app.gameActionPending ||
        (liveRoute.kind === "mtt_table" && app._mttActionPending)
      }
      .game=${app.game}
      .socialAction=${app.socialAction}
      .tableLog=${app.tableLog}
      .user=${app.user}
    ></phg-game
    >${renderProfileSettingsModal(app)}${renderProfileSignInModal(
      app,
    )}${renderProfileSignUpModal(app)}`;
}

/**
 * @param {App} app
 * @param {{ tableId: string }} historyRoute
 */
export function renderHistoryView(app, historyRoute) {
  const listData = app._historyListTask.value;
  const handData = app._historyHandTask.value;

  return html`<phg-history
    .gameId=${historyRoute.tableId}
    .handNumber=${app._historyHandNumber}
    .hand=${handData?.hand}
    .view=${handData?.view}
    .replay=${handData?.replay}
    .handList=${listData?.hands}
    .playerId=${listData?.playerId}
  ></phg-history>`;
}

/**
 * @param {App} app
 */
export function renderPlayerProfileView(app) {
  return html`<phg-player-profile
    .profile=${app._playerProfileTask.value}
  ></phg-player-profile>`;
}

/**
 */
export function renderHomeView() {
  return html`<phg-home></phg-home>`;
}

/**
 */
export function renderAboutView() {
  return html`<phg-about></phg-about>`;
}

/**
 * @param {App} app
 */
export function renderTournamentsView(app) {
  return html`<phg-tournaments .user=${app.user}></phg-tournaments>`;
}

/**
 * @param {App} app
 */
export function renderMttLobbyView(app) {
  return html`<phg-mtt-lobby
    .tournamentId=${app._mttTournamentId}
    .tournament=${app._mttView}
    .user=${app.user}
    .actionPending=${app._mttActionPending}
  ></phg-mtt-lobby>`;
}

/**
 */
export function renderReleaseNotesView() {
  return html`<phg-release-notes></phg-release-notes>`;
}

/**
 * @param {App} app
 */
export function renderAvatarMakerView(app) {
  return html`<phg-avatar-maker
    .avatar=${app._settingsAvatar ?? DEFAULT_AVATAR}
    @avatar-cancel=${() => {
      window.history.back();
    }}
    @avatar-done=${(
      /** @type {CustomEvent<{ avatar: NonNullable<App["_settingsAvatar"]> }>} */ event,
    ) => {
      applyAvatarDraft(app, event.detail.avatar);
    }}
  ></phg-avatar-maker>`;
}

/**
 * @param {App} app
 * @param {import("lit").TemplateResult} content
 * @param {{ navigationRenderer?: ((shell: import('./app-shell.js').AppShell) => import("lit").TemplateResult|string) }} [options]
 */
export function renderShellView(app, content, options = {}) {
  return html`<phg-app-shell
      .user=${app.user}
      .path=${app.path}
      .navigationRenderer=${options.navigationRenderer ?? undefined}
      .content=${content}
    ></phg-app-shell
    >${renderProfileSettingsModal(app)}${renderProfileSignInModal(
      app,
    )}${renderProfileSignUpModal(app)}`;
}

/**
 * @param {App} app
 * @param {import('./app-route-state.js').ShellPage} page
 */
export function renderShellPageView(app, page) {
  /** @type {Record<typeof page, () => import("lit").TemplateResult>} */
  const pageViews = {
    about: () => renderAboutView(),
    help: () =>
      html`<phg-help .article=${findHelpArticle(app.path)}></phg-help>`,
    avatar: () => renderAvatarMakerView(app),
    home: () => renderHomeView(),
    learn: () => html`<phg-learn-modes></phg-learn-modes>`,
    learn_chapter: () =>
      html`<phg-learn-chapter
        .chapter=${findLearnChapter(app.path)}
        .user=${app.user}
      ></phg-learn-chapter>`,
    learn_preflop: () =>
      html`<phg-learn
        .user=${app.user}
        .rangeOpen=${app._modal === "learn-details"}
        @seat-settings=${() => {
          openAppModal(app, "settings");
        }}
        @open-details=${() => {
          openAppModal(app, "learn-details");
        }}
        @close-details=${() => {
          closeAppModal(app);
        }}
      ></phg-learn>`,
    mtt_lobby: () => renderMttLobbyView(app),
    play_bots: () => html`<phg-play-bots></phg-play-bots>`,
    player_profile: () => renderPlayerProfileView(app),
    release_notes: () => renderReleaseNotesView(),
    tournaments: () => renderTournamentsView(app),
  };
  const content = pageViews[page]();
  return renderShellView(app, content, {
    navigationRenderer:
      page === "avatar" || page === "mtt_lobby" ? () => "" : undefined,
  });
}
