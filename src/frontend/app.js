import { html, LitElement } from "lit";
import { Task, TaskStatus } from "@lit/task";
import "./home.js";
import "./learn.js";
import "./play-bots.js";
import "./learn-modes.js";
import "./about.js";
import "./tournaments.js";
import "./index.js";
import "./history.js";
import "./mtt-lobby.js";
import "./player-profile.js";
import "./release-notes.js";
import "./app-shell.js";
import "./toasts.js";
import "./modal.js";
import {
  connectAppEventHandlers,
  createAppEventHandlers,
  disconnectAppEventHandlers,
} from "./app-event-handlers.js";
import {
  renderGameView,
  renderHistoryView,
  renderLeaveTableModal,
  renderShellPageView,
  renderToastStack,
} from "./app-render.js";
import { renderAuthStatus } from "./app-auth-status.js";
import {
  getHistoryApiBase,
  getHistoryPath,
  isHistoryRouteForTableId,
  parseAppPath,
  syncAppRouteState,
} from "./app-route-state.js";
import * as ws from "./app-websocket.js";
import * as mttRouting from "./app-mtt-routing.js";
import { syncProfileDraft } from "./app-profile-actions.js";
import { getAppModal, navigateApp } from "./app-navigation.js";
import { showToast } from "./app-toasts.js";
import { holdsActiveSeat } from "./seat-utils.js";

/**
 * @typedef {import('../backend/game-routes.js').UserResponse} UserResponse
 * @typedef {import('../backend/user.js').UserSettings} UserSettings
 * @typedef {import('../backend/history-routes.js').HandListResponse} HandListResponse
 * @typedef {import('../backend/history-routes.js').HandResponse} HandResponse
 * @typedef {import('../backend/player-profile.js').PlayerProfile} PlayerProfile
 * @typedef {import('../backend/sign-in-routes.js').SignInVerifyResponse} SignInVerifyResponse
 * @typedef {import('../backend/sign-in-routes.js').SignInRefusalResponse} SignInRefusalResponse
 * @typedef {ReturnType<typeof setTimeout>} TimeoutId
 */

export class App extends LitElement {
  createRenderRoot() {
    return this;
  }

  static get properties() {
    return {
      path: { type: String },
      toasts: { type: Array },
      // User state (fetched via HTTP)
      user: { type: Object },
      // Game state (managed here, passed to phg-game)
      game: { type: Object },
      // Latest social websocket message for live game view
      socialAction: { type: Object },
      gameConnectionStatus: { type: String },
      gameActionPending: { type: Boolean },
      // History route params (triggers tasks)
      _historyTableId: { state: true },
      _historyHandNumber: { state: true },
      _historyListRefreshNonce: { state: true },
      _mttTournamentId: { state: true },
      _mttView: { state: true },
      _mttLoading: { state: true },
      _mttError: { state: true },
      _mttActionPending: { state: true },
      _playerProfileId: { state: true },
      _modal: { state: true },
      _heldTraversalKey: { state: true },
      _settingsVolume: { state: true },
      _settingsVibration: { state: true },
      _settingsAmountDisplay: { state: true },
      _settingsName: { state: true },
      _settingsAvatar: { state: true },
    };
  }

  constructor() {
    super();
    this.path = window.location.pathname;
    /** @type {import('./toasts.js').Toast[]} */
    this.toasts = [];
    /** @type {UserResponse | undefined} */
    this.user = undefined;
    /** @type {import('../backend/poker/player-view.js').PlayerView | undefined} */
    this.game = undefined;
    /** @type {import('../backend/ws-json.js').SocialMessage | undefined} */
    this.socialAction = undefined;
    /** @type {"disconnected" | "connecting" | "connected"} */
    this.gameConnectionStatus = "disconnected";
    this.gameActionPending = false;
    /** @type {string | undefined} */
    this._pendingGameActionId = undefined;
    /** @type {TimeoutId | undefined} */
    this._pendingGameActionTimeoutId = undefined;
    /** @type {string | undefined} */
    this._activeGameId = undefined;
    /** @type {string | undefined} */
    this._activeGamePath = undefined;
    /** @type {WebSocket | undefined} */
    this._socket = undefined;
    /** @type {{ socket: WebSocket, timeoutId: TimeoutId, pingId: string } | undefined} */
    this._socketHealthCheck = undefined;
    /** @type {TimeoutId | undefined} */
    this._reconnectTimeoutId = undefined;
    this._reconnectAttempt = 0;
    this._awaitingGameSnapshot = false;
    /** @type {WeakSet<WebSocket>} */
    this._intentionalSocketCloses = new WeakSet();
    /** @type {string | undefined} */
    this._historyTableId = undefined;
    /** @type {number | undefined} */
    this._historyHandNumber = undefined;
    this._historyListRefreshNonce = 0;
    /** @type {string | undefined} */
    this._mttTournamentId = undefined;
    /** @type {import('../backend/mtt.js').ManagedTournamentView | undefined} */
    this._mttView = undefined;
    this._mttLoading = false;
    this._mttError = "";
    this._mttActionPending = false;
    this._allowMttLobby = false;
    /** @type {string | undefined} */
    this._playerProfileId = undefined;
    this._modal = getAppModal(window.location.href);
    const historyState =
      /** @type {import('./app-navigation.js').AppNavigationState | null} */ (
        history.state
      );
    this._modalHistoryEntry = historyState?.modalEntry === true;
    /** @type {string|undefined} */
    this._heldTraversalKey = undefined;
    /** @type {string|undefined} */
    this._confirmedTraversalKey = undefined;
    this._settingsVolume = 0.75;
    this._settingsVibration = true;
    /** @type {NonNullable<UserSettings["amountDisplay"]>} */
    this._settingsAmountDisplay = "default";
    this._settingsName = "";
    /** @type {UserSettings["avatar"]} */
    this._settingsAvatar = undefined;
    this._settingsDraftActive = false;
    this._signInCallbackHandled = false;
    this._signInPrefillEmail = "";
    this._eventHandlers = createAppEventHandlers(this);
  }

  /** @param {string} value */
  _normalizeCallbackReturnPath(value) {
    if (!value.startsWith("/")) {
      return "/";
    }
    if (value.startsWith("//")) {
      return "/";
    }
    return value;
  }

  _isSignInCallbackRoute() {
    return window.location.pathname === "/auth/email-sign-in/callback";
  }

  async _handleSignInCallback() {
    if (this._signInCallbackHandled) return;
    this._signInCallbackHandled = true;

    const url = new URL(window.location.href);
    if (!this._isSignInCallbackRoute()) return;

    const token = url.searchParams.get("token") ?? "";
    if (!token) {
      showToast(this, { message: "Unable to sign in", variant: "error" });
      navigateApp(this, "/", { replace: true });
      return;
    }

    let returnTo;
    try {
      const res = await fetch("/api/sign-in-links/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (res.status === 409) {
        const { error, returnPath } = /** @type {SignInRefusalResponse} */ (
          await res.json()
        );
        showToast(this, { message: error, variant: "error" });
        const page = new URL(
          this._normalizeCallbackReturnPath(returnPath),
          window.location.origin,
        );
        page.searchParams.delete("action");
        returnTo = `${page.pathname}${page.search}${page.hash}`;
        await this._fetchUser();
      } else {
        if (!res.ok) throw new Error("Invalid or expired sign-in link");
        const { returnPath } = /** @type {SignInVerifyResponse} */ (
          await res.json()
        );
        returnTo = this._normalizeCallbackReturnPath(returnPath);
        showToast(this, {
          message: "Signed in successfully",
          variant: "success",
        });
        await this._fetchUser();
      }
    } catch {
      returnTo = this._handleFailedSignInLink(url);
    }

    const nextUrl = new URL(returnTo, window.location.origin);
    const nextPath = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`;
    navigateApp(this, nextPath, { replace: true });
  }

  /**
   * @param {URL} url
   * @returns {string}
   */
  _handleFailedSignInLink(url) {
    const fallback = url.searchParams.get("fallback");
    const email = url.searchParams.get("email");
    if (!fallback || !email) {
      showToast(this, { message: "Unable to sign in", variant: "error" });
      return "/";
    }

    showToast(this, {
      message: "This link has expired or was already used. Sign in again.",
      variant: "error",
    });
    this._signInPrefillEmail = email;
    const retryUrl = new URL(
      this._normalizeCallbackReturnPath(fallback),
      window.location.origin,
    );
    retryUrl.searchParams.set("modal", "sign-in");
    return `${retryUrl.pathname}${retryUrl.search}`;
  }

  // --- History Tasks ---

  // Getters for backward compatibility with tests
  get historyHandList() {
    if (this._historyListTask.status !== TaskStatus.COMPLETE) return [];
    return this._historyListTask.value?.hands ?? [];
  }

  _historyListTask = new Task(this, {
    task: async ([historyApiBase], { signal }) => {
      if (!historyApiBase) return;
      const res = await fetch(historyApiBase, { signal });
      if (!res.ok) throw new Error("Failed to load hand history");
      return /** @type {Promise<HandListResponse>} */ (res.json());
    },
    args: () => [this._historyApiBase(), this._historyListRefreshNonce],
  });

  _historyHandTask = new Task(this, {
    task: async ([historyApiBase, handNumber], { signal }) => {
      if (!historyApiBase || !handNumber) return;
      const res = await fetch(`${historyApiBase}/${handNumber}`, { signal });
      if (!res.ok) throw new Error("Hand not found");
      return /** @type {Promise<HandResponse>} */ (res.json());
    },
    args: () => [this._historyApiBase(), this._historyHandNumber],
  });

  _playerProfileTask = new Task(this, {
    task: async ([playerId], { signal }) => {
      if (!playerId) return;
      const res = await fetch(`/api/players/${playerId}`, { signal });
      if (!res.ok) throw new Error("Player not found");
      return /** @type {Promise<PlayerProfile>} */ (res.json());
    },
    args: () => [this._playerProfileId],
  });

  connectedCallback() {
    super.connectedCallback();
    connectAppEventHandlers(this);
    if (this._isSignInCallbackRoute()) {
      void this._handleSignInCallback();
    } else {
      this._fetchUser();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    disconnectAppEventHandlers(this);
    this.disconnectFromGame();
  }

  async _fetchUser() {
    try {
      const res = await fetch("/api/users/me");
      if (res.ok) {
        this.user = /** @type {UserResponse} */ (await res.json());
      }
    } catch (error) {
      this.reportFrontendError(error);
      showToast(this, { message: "Unable to load profile", variant: "error" });
    }
  }

  /** @param {string} path */
  _getHomeRedirectPath(path) {
    if (path !== "/") return;

    const nextPath = this._activeGamePath ?? this.user?.activeGamePath;
    return nextPath && nextPath !== "/" ? nextPath : undefined;
  }

  _maybeRedirectHomeRoute() {
    const nextPath = this._getHomeRedirectPath(this.path);
    if (!nextPath || nextPath === this.path) return false;

    navigateApp(this, nextPath, { replace: true });
    return true;
  }

  /** @param {import('zod').input<typeof import('../backend/game-requests.js').UserUpdateRequest>} updates */
  async _updateUser(updates) {
    try {
      const res = await fetch("/api/users/me", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      if (res.ok) {
        const user = /** @type {UserResponse} */ (await res.json());
        this.user = user;
        this._settingsVolume = user.settings.volume;
        this._settingsVibration = user.settings.vibration;
        this._settingsAmountDisplay = user.settings.amountDisplay ?? "default";
        return true;
      }
    } catch (error) {
      this.reportFrontendError(error);
    }
    return false;
  }

  // --- Game WebSocket Management ---

  _resumeConnectionIfNeeded() {
    if (!this.user && !this._isSignInCallbackRoute()) {
      void this._fetchUser();
      return;
    }
    ws.resumeConnectionIfNeeded(this);
  }

  disconnectFromGame() {
    ws.disconnectFromGame(this);
  }

  /** @param {import('../backend/client-message.js').ClientMessageInput} message */
  sendToGame(message) {
    ws.sendToGame(this, message);
  }

  /** @param {Record<string, unknown>} error */
  reportFrontendError(error) {
    ws.reportFrontendError(this, error);
  }

  handleGameNotFound() {
    ws.handleGameNotFound(this);
  }

  /** @param {number} handNumber */
  handleHandSelect(handNumber) {
    if (handNumber === this._historyHandNumber) return;
    const nextPath = this._getHistoryPath(handNumber);
    navigateApp(this, nextPath, { replace: true });
  }

  _clearHistoryState() {
    this._historyTableId = undefined;
    this._historyHandNumber = undefined;
  }

  _hasHistoryRoute() {
    return !!this._historyTableId;
  }

  _historyApiBase() {
    return this._hasHistoryRoute() ? this._getHistoryApiBase() : undefined;
  }

  _requireHistoryTableId() {
    if (!this._historyTableId) {
      throw new Error("Expected active history route state");
    }
    return this._historyTableId;
  }

  _getHistoryApiBase() {
    return getHistoryApiBase(this._requireHistoryTableId());
  }

  /** @param {number} [handNumber] */
  _getHistoryPath(handNumber) {
    return getHistoryPath(this._requireHistoryTableId(), handNumber);
  }

  // --- MTT Routing ---

  /** @param {Parameters<typeof mttRouting.syncMttRoute>[1]} liveRoute */
  _syncMttRoute(liveRoute) {
    mttRouting.syncMttRoute(this, liveRoute);
  }

  /** @param {boolean} allowMttLobby */
  _setMttLobbyOverride(allowMttLobby) {
    mttRouting.setMttLobbyOverride(this, allowMttLobby);
  }

  _maybeRedirectMttRoute() {
    mttRouting.maybeRedirectMttRoute(this);
  }

  /** @param {import('../backend/game-routes.js').MttAction} action */
  async performMttAction(action) {
    return mttRouting.performMttAction(this, action);
  }

  /** @param {string} name */
  async renameMttTournament(name) {
    return mttRouting.renameMttTournament(this, name);
  }

  /** @param {import('lit').PropertyValues<App>} changedProperties */
  willUpdate(changedProperties) {
    syncProfileDraft(this);
    if (changedProperties.has("path")) {
      const route = parseAppPath(this.path);
      syncAppRouteState(this, route);
      if (route.page === "avatar") void import("./avatar-maker.js");
    }
  }

  _syncMttRouteFromPath() {
    const { liveRoute } = parseAppPath(this.path);
    if (liveRoute) {
      this._syncMttRoute(liveRoute);
    } else if (this._mttTournamentId) {
      this._syncMttRoute(undefined);
    }
  }

  _redirectToLatestHandIfNeeded() {
    if (!this._hasHistoryRoute()) return;
    if (this._historyListTask.status !== TaskStatus.COMPLETE) return;
    const latest = this._historyListTask.value?.hands.at(-1);
    if (
      this._historyHandNumber === undefined &&
      latest &&
      this.path === this._getHistoryPath()
    ) {
      const nextPath = this._getHistoryPath(latest.hand_number);
      navigateApp(this, nextPath, { replace: true });
    }
  }

  _handleTaskErrors() {
    if (this._historyListTask.status === TaskStatus.ERROR) {
      const error = /** @type {Error} */ (this._historyListTask.error);
      showToast(this, { message: error.message, variant: "error" });
      navigateApp(this, this._activeGamePath ?? "/", { replace: true });
    }

    if (this._historyHandTask.status === TaskStatus.ERROR) {
      const error = /** @type {Error} */ (this._historyHandTask.error);
      showToast(this, { message: error.message, variant: "error" });
      navigateApp(this, this._activeGamePath ?? "/", { replace: true });
    }

    if (this._playerProfileTask.status === TaskStatus.ERROR) {
      const error = /** @type {Error} */ (this._playerProfileTask.error);
      showToast(this, { message: error.message, variant: "error" });
      navigateApp(this, "/", { replace: true });
    }
  }

  updated() {
    if (this._maybeRedirectHomeRoute()) {
      return;
    }
    this._syncMttRouteFromPath();
    this._redirectToLatestHandIfNeeded();
    this._handleTaskErrors();
    this._maybeRedirectMttRoute();
  }

  /** @param {import('./app-route-state.js').AppRoute} route */
  _renderRoute(route) {
    if (route.page === "history") {
      return renderHistoryView(this, route.historyRoute);
    }
    if (route.page === "game") return renderGameView(this, route.liveRoute);
    return renderShellPageView(this, route.page);
  }

  /**
   * @param {string} path
   * @returns {string|undefined}
   */
  _getConnectionPath(path) {
    const resolvedPath = this._getHomeRedirectPath(path) ?? path;
    const route = parseAppPath(resolvedPath);
    if (route.resourcePath) return route.resourcePath;
    // Leaving the table for its history or the avatar editor keeps the
    // player connected, so they stay present and hear about their turn.
    if (
      route.page === "avatar" ||
      isHistoryRouteForTableId(resolvedPath, this._activeGameId)
    ) {
      return this._activeGamePath;
    }
    return undefined;
  }

  /** @param {string} path */
  _leavesActiveSeat(path) {
    return (
      !!this._activeGamePath &&
      !!this.game &&
      holdsActiveSeat(this.game.seats) &&
      this._getConnectionPath(path) !== this._activeGamePath
    );
  }

  render() {
    const currentPath = this._getHomeRedirectPath(this.path) ?? this.path;
    const route = parseAppPath(currentPath);

    ws.manageConnection(
      this,
      this.user ? this._getConnectionPath(this.path) : undefined,
    );

    const page = this._isSignInCallbackRoute()
      ? renderAuthStatus()
      : this._renderRoute(route);
    return html`${renderToastStack(this, !route.liveRoute)}${page}${renderLeaveTableModal(this)}`;
  }
}

customElements.define("phg-app", App);
