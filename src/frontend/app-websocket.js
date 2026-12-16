import { getTablePath, matchLiveRoute } from "../shared/routes.js";
import { WS_CLOSE_GAME_NOT_FOUND } from "../shared/ws-close-codes.js";
import { createFrontendErrorReport } from "./error-reporting.js";
import { isHistoryRouteForTableId } from "./app-route-state.js";
import { navigateApp } from "./app-navigation.js";
import { followMissedReseat } from "./app-mtt-routing.js";
import { formatCurrency } from "../shared/currency.js";
import * as Audio from "./audio.js";
import { showToast } from "./app-toasts.js";
import { findOwnSeatIndex } from "./seat-utils.js";
import { TABLE_LOG_LIMIT } from "../shared/table-log.js";

/**
 * @typedef {import('./app.js').App} App
 * @typedef {import('../backend/ws-json.js').ServerMessage} ServerMessage
 * @typedef {import('../backend/ws-json.js').SocialMessage} SocialMessage
 * @typedef {SocialMessage | { type: "social", action: "voice", seat: number, delay: number, duration: number }} TableTalk - a voice clip plays in delay seconds, for duration seconds
 * @typedef {import('../backend/mtt.js').ManagedTournamentView} ManagedTournamentView
 * @typedef {Exclude<ServerMessage, import('../backend/poker/player-view.js').PlayerView | import('../backend/ws-json.js').ActionErrorMessage>} TypedServerMessage
 */

const RESUME_SOCKET_HEALTH_TIMEOUT_MS = 1500;
const ACTION_RESULT_TIMEOUT_MS = 3000;
const INITIAL_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 10_000;
const UNCORRELATED_ACTIONS = new Set(["chat", "emote", "ping"]);

/** @param {App} app */
function resetPendingGameAction(app) {
  if (app._pendingGameActionTimeoutId !== undefined) {
    clearTimeout(app._pendingGameActionTimeoutId);
  }
  app._pendingGameActionTimeoutId = undefined;
  app._pendingGameActionId = undefined;
  app.gameActionPending = false;
}

/** @param {App} app */
function startPendingGameActionTimeout(app) {
  app._pendingGameActionTimeoutId = setTimeout(() => {
    showToast(app, {
      message: "Reconnecting to sync the game",
      variant: "error",
    });
    restartConnection(app);
  }, ACTION_RESULT_TIMEOUT_MS);
}

/**
 * @param {App} app
 * @param {string | undefined} actionId
 */
function resolvePendingGameAction(app, actionId) {
  if (actionId === undefined || app._pendingGameActionId !== actionId) {
    showToast(app, {
      message: "Game connection was out of sync",
      variant: "error",
    });
    restartConnection(app);
    return;
  }
  resetPendingGameAction(app);
}

/**
 * @param {App} app
 * @param {WebSocket} socket
 */
function clearSocketHealthCheck(app, socket) {
  if (app._socketHealthCheck?.socket !== socket) return;
  clearTimeout(app._socketHealthCheck.timeoutId);
  app._socketHealthCheck = undefined;
}

/**
 * @param {App} app
 * @param {string | undefined} pingId
 */
function resolveSocketHealthCheck(app, pingId) {
  const healthCheck = app._socketHealthCheck;
  if (!healthCheck || healthCheck.pingId !== pingId) return;
  clearSocketHealthCheck(app, healthCheck.socket);
}

/** @param {App} app */
function clearReconnectTimer(app) {
  if (app._reconnectTimeoutId !== undefined) {
    clearTimeout(app._reconnectTimeoutId);
    app._reconnectTimeoutId = undefined;
  }
}

/**
 * @param {App} app
 * @param {string} path
 */
function scheduleReconnect(app, path) {
  clearReconnectTimer(app);
  const delay = Math.min(
    INITIAL_RECONNECT_DELAY_MS * 2 ** app._reconnectAttempt,
    MAX_RECONNECT_DELAY_MS,
  );
  app._reconnectAttempt += 1;
  app.gameConnectionStatus = "connecting";
  app._reconnectTimeoutId = setTimeout(() => {
    app._reconnectTimeoutId = undefined;
    if (!app._socket && app._activeGamePath === path) {
      reconnectIfNeeded(app);
    }
  }, delay);
}

/** @param {App} app */
function closeCurrentSocket(app) {
  if (app._socket) {
    clearSocketHealthCheck(app, app._socket);
    app._intentionalSocketCloses.add(app._socket);
    app._socket.close();
    app._socket = undefined;
  }
}

/** @param {App} app */
function restartConnection(app) {
  if (!app._activeGamePath) return;
  const path = app._activeGamePath;

  clearReconnectTimer(app);
  closeCurrentSocket(app);

  app.gameConnectionStatus = "disconnected";
  resetPendingGameAction(app);
  connectToGame(app, path);
}

/**
 * @param {App} app
 * @param {WebSocket} socket
 */
function runSocketHealthCheck(app, socket) {
  clearSocketHealthCheck(app, socket);
  const pingId = crypto.randomUUID();
  const timeoutId = setTimeout(() => {
    restartConnection(app);
  }, RESUME_SOCKET_HEALTH_TIMEOUT_MS);

  app._socketHealthCheck = { socket, timeoutId, pingId };
  socket.send(JSON.stringify({ action: "ping", pingId }));
}

/**
 * @param {App} app
 * @param {SocialMessage} data
 */
function handleSocialMessage(app, data) {
  if (
    !matchLiveRoute(app.path) ||
    document.visibilityState === "hidden" ||
    app._socketHealthCheck
  ) {
    return;
  }
  app.socialAction = data;
}

/**
 * Plays a voice clip, and shows its speaker talking for as long as it plays.
 * @param {App} app
 * @param {ArrayBuffer} frame - the speaker's seat in its first byte, then the clip
 */
async function playVoiceFrame(app, frame) {
  const seat = /** @type {number} */ (new Uint8Array(frame, 0, 1)[0]);
  const playing = await Audio.playVoiceClip(frame.slice(1));
  if (playing) {
    app.socialAction = { type: "social", action: "voice", seat, ...playing };
  }
}

/**
 * Announces level increases after the initial table snapshot.
 * @param {App} app
 * @param {import('../backend/poker/player-view.js').PlayerView} game
 */
function notifyTournamentLevelChange(app, game) {
  const previousLevel = app.game?.tournament?.level;
  const tournament = game.tournament;
  if (
    app._awaitingGameSnapshot ||
    previousLevel === undefined ||
    !tournament ||
    tournament.level <= previousLevel ||
    !matchLiveRoute(app.path)
  ) {
    return;
  }

  const { small, big, ante } = game.blinds;
  const anteMessage = ante > 0 ? ` · Ante ${formatCurrency(ante)}` : "";
  showToast(app, {
    message: `Level ${tournament.level} · Blinds ${formatCurrency(small)}/${formatCurrency(big)}${anteMessage}`,
    variant: "info",
  });
}

/**
 * Whether the viewer holds a seat and is the one to act.
 * @param {import('../backend/poker/player-view.js').PlayerView} game
 * @returns {boolean}
 */
export function isOwnTurn(game) {
  const { actingSeat } = game.hand;
  return (
    actingSeat !== undefined && actingSeat === findOwnSeatIndex(game.seats)
  );
}

/**
 * Plays the table's turn alert for a player away from the table, such as in
 * the avatar editor. The table view alerts on its own.
 * @param {App} app
 * @param {import('../backend/poker/player-view.js').PlayerView} game
 */
function alertTurnAwayFromTable(app, game) {
  if (
    matchLiveRoute(app.path) ||
    !isOwnTurn(game) ||
    (app.game && isOwnTurn(app.game))
  ) {
    return;
  }
  Audio.playTurnSound();
  Audio.playTurnVibration();
}

/**
 * @param {App} app
 * @param {ManagedTournamentView} tournament
 */
function handleTournamentState(app, tournament) {
  const previousTableId = app._mttView?.currentPlayer.tableId;
  app._mttView = tournament;
  followMissedReseat(app, tournament, previousTableId);
  app._maybeRedirectMttRoute();
}

/** @type {{ [Type in TypedServerMessage["type"]]: (app: App, message: Extract<TypedServerMessage, { type: Type }>) => void }} */
const typedMessageHandlers = {
  pong: (app, message) => {
    resolveSocketHealthCheck(app, message.pingId);
  },
  actionResult: (app, message) => {
    resolvePendingGameAction(app, message.actionId);
  },
  social: handleSocialMessage,
  tableLog: (app, message) => {
    app.tableLog = message.entries;
  },
  tableLogEntries: (app, message) => {
    app.tableLog = [...app.tableLog, ...message.entries].slice(
      -TABLE_LOG_LIMIT,
    );
  },
  history: (app) => {
    if (isHistoryRouteForTableId(app.path, app._activeGameId)) {
      app._historyListRefreshNonce += 1;
    }
  },
  tournamentState: (app, message) => {
    handleTournamentState(app, message.tournament);
  },
  playerMoved: (app, message) => {
    showToast(app, {
      message: `Moved to ${message.tableName}`,
      variant: "info",
    });
    navigateApp(
      app,
      getTablePath("mtt", message.tableId, message.tournamentId),
      { replace: true },
    );
  },
};

/**
 * @param {App} app
 * @param {TypedServerMessage} message
 */
function handleTypedSocketMessage(app, message) {
  const handler =
    /** @type {(app: App, message: TypedServerMessage) => void} */ (
      typedMessageHandlers[message.type]
    );
  handler(app, message);
}

/**
 * @param {App} app
 * @param {import('../backend/ws-json.js').ActionErrorMessage} message
 */
function handleActionError(app, message) {
  if (app._pendingGameActionId) {
    resolvePendingGameAction(
      app,
      "actionId" in message ? message.actionId : undefined,
    );
  }
  showToast(app, { message: message.error.message, variant: "error" });
}

/**
 * Connects to a game via WebSocket
 * @param {App} app
 * @param {string} path
 */
export function connectToGame(app, path) {
  // Every caller connects to a live table's path.
  const liveRoute = /** @type {import('./app-route-state.js').LiveRoute} */ (
    matchLiveRoute(path)
  );

  // Already connected to this game
  if (app._activeGamePath === path && app._socket) {
    return;
  }

  clearReconnectTimer(app);

  const isSameGame = app._activeGamePath === path;
  // Disconnect from previous game if different
  if (app._activeGamePath && !isSameGame) {
    disconnectFromGame(app);
  }

  app._activeGameId =
    liveRoute.kind === "mtt" ? liveRoute.tournamentId : liveRoute.tableId;
  app._activeGamePath = path;
  if (!isSameGame) {
    app.game = undefined;
    app.tableLog = [];
    app._reconnectAttempt = 0;
  }
  app._awaitingGameSnapshot = true;
  app.socialAction = undefined;
  app.gameConnectionStatus = "connecting";
  resetPendingGameAction(app);
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${protocol}//${window.location.host}${path}`);
  app._socket = socket;

  socket.onopen = () => {
    if (app._socket !== socket) return;
    app._reconnectAttempt = 0;
    app.gameConnectionStatus = "connected";
  };

  socket.binaryType = "arraybuffer";
  socket.onmessage = (event) => {
    if (app._socket !== socket) return;
    if (event.data instanceof ArrayBuffer) {
      void playVoiceFrame(app, event.data);
      return;
    }
    const data = /** @type {ServerMessage} */ (JSON.parse(event.data));
    if ("error" in data) {
      handleActionError(app, data);
      return;
    }
    if ("type" in data) {
      handleTypedSocketMessage(app, data);
      return;
    }

    notifyTournamentLevelChange(app, data);
    alertTurnAwayFromTable(app, data);
    app._awaitingGameSnapshot = false;
    app.game = data;
  };

  socket.onerror = () => {
    if (app._socket !== socket) return;
    app.gameConnectionStatus = "connecting";
  };

  socket.onclose = (event) => {
    const intentionallyClosed =
      Boolean(app._intentionalSocketCloses.has(socket)) ||
      app._socket !== socket;
    app._intentionalSocketCloses.delete(socket);

    if (app._socket !== socket) {
      return;
    }

    clearSocketHealthCheck(app, socket);
    app._socket = undefined;
    app.gameConnectionStatus = "disconnected";
    resetPendingGameAction(app);
    if (event.code === WS_CLOSE_GAME_NOT_FOUND) {
      handleGameNotFound(app);
      return;
    }
    // Reconnect automatically unless we closed intentionally
    if (!intentionallyClosed && app._activeGamePath === path) {
      scheduleReconnect(app, path);
    }
  };
}

/**
 * Reconnects to the active game if the socket is closed
 * @param {App} app
 */
export function reconnectIfNeeded(app) {
  if (
    app._activeGamePath &&
    (!app._socket || app._socket.readyState === WebSocket.CLOSED)
  ) {
    clearReconnectTimer(app);
    if (app._socket) {
      closeCurrentSocket(app);
    }
    connectToGame(app, app._activeGamePath);
  }
}

/**
 * Refreshes the current game connection when the page becomes visible again.
 * @param {App} app
 */
export function resumeConnectionIfNeeded(app) {
  if (!app._activeGamePath) return;
  app._reconnectAttempt = 0;
  clearReconnectTimer(app);
  if (!app._socket || app._socket.readyState === WebSocket.CLOSED) {
    reconnectIfNeeded(app);
    return;
  }
  if (app._socket.readyState === WebSocket.CONNECTING) {
    restartConnection(app);
    return;
  }
  if (app._socket.readyState === WebSocket.OPEN) {
    runSocketHealthCheck(app, app._socket);
  }
}

/**
 * Disconnects from the current game
 * @param {App} app
 */
export function disconnectFromGame(app) {
  clearReconnectTimer(app);
  closeCurrentSocket(app);
  app._activeGameId = undefined;
  app._activeGamePath = undefined;
  app._socketHealthCheck = undefined;
  app._reconnectAttempt = 0;
  app._awaitingGameSnapshot = false;
  app.game = undefined;
  app.tableLog = [];
  app.socialAction = undefined;
  app.gameConnectionStatus = "disconnected";
  resetPendingGameAction(app);
}

/**
 * Sends a message to the game via WebSocket
 * @param {App} app
 * @param {import('../backend/client-message.js').ClientMessageInput | ArrayBuffer} message - a voice clip goes as bytes
 */
export function sendToGame(app, message) {
  if (app._socket?.readyState !== WebSocket.OPEN) return;
  if (message instanceof ArrayBuffer) {
    app._socket.send(message);
    return;
  }

  const correlated = !UNCORRELATED_ACTIONS.has(message.action);
  if (correlated && app._pendingGameActionId) {
    showToast(app, {
      message: "Waiting for the previous game action",
      variant: "info",
    });
    return;
  }

  const actionId = correlated ? crypto.randomUUID() : undefined;
  if (actionId) {
    app._pendingGameActionId = actionId;
    app.gameActionPending = true;
  }
  app._socket.send(
    JSON.stringify({ ...message, ...(actionId && { actionId }) }),
  );
  if (actionId) {
    startPendingGameActionTimeout(app);
  }
}

/**
 * Reports a frontend error to the backend
 * @param {App} app
 * @param {Record<string, unknown>} error
 */
export function reportFrontendError(app, error) {
  const payload = createFrontendErrorReport(
    error,
    window.location.pathname,
    app._activeGameId,
    app.gameConnectionStatus,
  );

  void fetch("/api/client-errors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    keepalive: true,
  }).catch(() => {});
}

/**
 * Handles the case when a game is not found
 * @param {App} app
 */
export function handleGameNotFound(app) {
  const liveRoute = matchLiveRoute(app.path);
  disconnectFromGame(app);
  // A bot table with no recorded hand cannot be rebuilt. Deal a new one.
  if (liveRoute?.kind === "bots") {
    showToast(app, { message: "That bot table has ended", variant: "info" });
    navigateApp(app, "/learn/bots", { replace: true });
    return;
  }
  showToast(app, {
    message:
      liveRoute?.kind === "mtt" ? "Tournament not found" : "Game not found",
    variant: "error",
  });
  navigateApp(app, "/", { replace: true });
}

/**
 * Manages WebSocket connection based on current path
 * @param {App} app
 * @param {string|undefined} path
 */
export function manageConnection(app, path) {
  if (path) {
    if (app._activeGamePath === path && !app._socket) {
      return;
    }
    connectToGame(app, path);
  } else if (app._activeGamePath) {
    disconnectFromGame(app);
  }
}
