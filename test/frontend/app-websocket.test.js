import { expect } from "@open-wc/testing";
import { MockWebSocket } from "./fixtures/index.js";
import {
  connectToGame,
  reconnectIfNeeded,
  resumeConnectionIfNeeded,
  sendToGame,
} from "../../src/frontend/app-websocket.js";
import { maybeRedirectMttRoute } from "../../src/frontend/app-mtt-routing.js";

function createApp(path = "/cash/testgame") {
  return {
    path,
    toasts: [],
    game: null,
    socialAction: null,
    gameConnectionStatus: "disconnected",
    gameActionPending: false,
    _pendingGameActionId: null,
    _pendingGameActionTimeoutId: undefined,
    _activeGameId: null,
    _activeGamePath: null,
    _socket: null,
    _socketHealthCheck: null,
    _reconnectTimeoutId: undefined,
    _reconnectAttempt: 0,
    _awaitingGameSnapshot: false,
    _mttView: null,
    _historyListRefreshNonce: 0,
    _intentionalSocketCloses: new WeakSet(),
    _setMttLobbyOverride(allowMttLobby) {
      this._allowMttLobby = allowMttLobby;
    },
  };
}

/**
 * A table view with no one acting, for tests that only care about other fields.
 * @param {object} [overrides]
 */
function gameView(overrides = {}) {
  return { hand: {}, seats: [], ...overrides };
}

/**
 * A table view where `actingSeat` acts and the viewer sits at seat 1.
 * @param {number} actingSeat
 */
function turnView(actingSeat) {
  return gameView({
    hand: { actingSeat },
    seats: [
      { empty: false, isCurrentPlayer: false },
      { empty: false, isCurrentPlayer: true },
    ],
  });
}

describe("app-websocket", () => {
  const OriginalWebSocket = globalThis.WebSocket;
  const originalLocation = window.location.href;
  let visibility;
  let originalVisibility;

  function interceptTestNavigation(event) {
    if (event.canIntercept) event.intercept({ handler() {} });
  }

  beforeEach(() => {
    window.navigation?.addEventListener("navigate", interceptTestNavigation);
    MockWebSocket.instances = [];
    globalThis.WebSocket = MockWebSocket;
    visibility = "visible";
    originalVisibility = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
  });

  afterEach(() => {
    window.navigation?.removeEventListener("navigate", interceptTestNavigation);
    history.replaceState({}, "", originalLocation);
    globalThis.WebSocket = OriginalWebSocket;
    if (originalVisibility) {
      Object.defineProperty(document, "visibilityState", originalVisibility);
    } else {
      delete document.visibilityState;
    }
  });

  it("reconnects when resume health check times out", () => {
    const app = createApp();
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const scheduledCallbacks = [];

    globalThis.setTimeout = (callback) => {
      scheduledCallbacks.push(callback);
      return scheduledCallbacks.length;
    };
    globalThis.clearTimeout = () => {};

    try {
      connectToGame(app, app.path);

      const first = MockWebSocket.instances.at(-1);
      resumeConnectionIfNeeded(app);

      expect(first.sent).to.have.length(1);
      expect(first.sent[0]).to.include({ action: "ping" });
      expect(first.sent[0].pingId).to.be.a("string");
      expect(scheduledCallbacks).to.have.length(1);

      scheduledCallbacks[0]();

      expect(MockWebSocket.instances).to.have.length(2);
      expect(app._socket).to.equal(MockWebSocket.instances[1]);
      expect(MockWebSocket.instances[1].url).to.include("testgame");
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });

  it("drops queued social messages until the resumed socket answers its health check", () => {
    const app = createApp();
    connectToGame(app, app.path);
    const socket = MockWebSocket.instances.at(-1);
    const social = {
      type: "social",
      action: "chat",
      seat: 0,
      message: "Hello",
    };
    socket.simulateMessage(social);
    expect(app.socialAction).to.deep.equal(social);

    visibility = "hidden";
    socket.simulateMessage({ ...social, message: "While hidden" });
    expect(app.socialAction).to.deep.equal(social);
    visibility = "visible";
    resumeConnectionIfNeeded(app);
    socket.simulateMessage({ ...social, message: "Queued while away" });
    expect(app.socialAction).to.deep.equal(social);

    socket.simulateMessage({ type: "pong", pingId: socket.sent[0].pingId });
    socket.simulateMessage({ ...social, message: "Fresh message" });
    expect(app.socialAction.message).to.equal("Fresh message");
  });

  it("keeps the socket when the resume health check receives a pong", () => {
    const app = createApp();
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const clearedTimeouts = [];

    globalThis.setTimeout = () => 456;
    globalThis.clearTimeout = (timeoutId) => {
      clearedTimeouts.push(timeoutId);
    };

    try {
      connectToGame(app, app.path);

      const first = MockWebSocket.instances.at(-1);
      resumeConnectionIfNeeded(app);
      first.simulateMessage({
        type: "pong",
        pingId: first.sent[0].pingId,
      });

      expect(MockWebSocket.instances).to.have.length(1);
      expect(app._socket).to.equal(first);
      expect(clearedTimeouts).to.deep.equal([456]);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });

  it("does not treat an unrelated message as a health-check response", () => {
    const app = createApp();
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const scheduledCallbacks = [];
    const clearedTimeouts = [];

    globalThis.setTimeout = (callback) => {
      scheduledCallbacks.push(callback);
      return scheduledCallbacks.length;
    };
    globalThis.clearTimeout = (timeoutId) => {
      clearedTimeouts.push(timeoutId);
    };

    try {
      connectToGame(app, app.path);
      const first = MockWebSocket.instances.at(-1);
      resumeConnectionIfNeeded(app);

      first.simulateMessage(gameView());
      expect(clearedTimeouts).to.deep.equal([]);

      scheduledCallbacks[0]();
      expect(MockWebSocket.instances).to.have.length(2);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });

  it("blocks another game action until the server acknowledges the first", () => {
    const app = createApp();
    connectToGame(app, app.path);
    const socket = MockWebSocket.instances.at(-1);

    sendToGame(app, { action: "call", seat: 0 });
    sendToGame(app, { action: "fold", seat: 0 });

    expect(socket.sent).to.have.length(1);
    expect(socket.sent[0]).to.include({ action: "call", seat: 0 });
    expect(socket.sent[0].actionId).to.be.a("string");
    expect(app.gameActionPending).to.equal(true);
    expect(app.toasts).to.deep.equal([
      {
        message: "Waiting for the previous game action",
        variant: "info",
      },
    ]);

    socket.simulateMessage({
      type: "actionResult",
      actionId: socket.sent[0].actionId,
      accepted: true,
    });

    expect(app.gameActionPending).to.equal(false);
  });

  it("reconnects visibly when an action result does not match", () => {
    const app = createApp();
    connectToGame(app, app.path);
    const socket = MockWebSocket.instances.at(-1);

    sendToGame(app, { action: "call", seat: 0 });
    socket.simulateMessage({
      type: "actionResult",
      actionId: "unexpected-action",
      accepted: true,
    });

    expect(MockWebSocket.instances).to.have.length(2);
    expect(app._socket).to.equal(MockWebSocket.instances[1]);
    expect(app.toasts).to.deep.equal([
      {
        message: "Game connection was out of sync",
        variant: "error",
      },
    ]);
  });

  it("shows why the server rejected an action and accepts the next one", () => {
    const app = createApp();
    connectToGame(app, app.path);
    const socket = MockWebSocket.instances.at(-1);

    sendToGame(app, { action: "call", seat: 0 });
    socket.simulateMessage({
      type: "actionResult",
      actionId: socket.sent[0].actionId,
      accepted: false,
      error: { message: "Not your turn" },
    });

    expect(app.toasts).to.deep.equal([
      { message: "Not your turn", variant: "error" },
    ]);
    sendToGame(app, { action: "fold", seat: 0 });
    expect(socket.sent[1]).to.include({ action: "fold", seat: 0 });
    socket.simulateMessage({
      type: "actionResult",
      actionId: socket.sent[1].actionId,
      accepted: true,
    });
  });

  it("reconnects when an error without an action ID arrives while an action is pending", () => {
    const app = createApp();
    connectToGame(app, app.path);

    sendToGame(app, { action: "call", seat: 0 });
    MockWebSocket.instances.at(-1).simulateMessage({
      error: { message: "Game not found" },
    });

    expect(MockWebSocket.instances).to.have.length(2);
    expect(app.toasts).to.deep.equal([
      { message: "Game connection was out of sync", variant: "error" },
      { message: "Game not found", variant: "error" },
    ]);
  });

  it("reconnects visibly when an action acknowledgement times out", () => {
    const app = createApp();
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const scheduledCallbacks = [];

    globalThis.setTimeout = (callback) => {
      scheduledCallbacks.push(callback);
      return scheduledCallbacks.length;
    };
    globalThis.clearTimeout = () => {};

    try {
      connectToGame(app, app.path);
      const first = MockWebSocket.instances.at(-1);

      sendToGame(app, { action: "call", seat: 0 });
      expect(scheduledCallbacks).to.have.length(1);

      scheduledCallbacks[0]();

      expect(MockWebSocket.instances).to.have.length(2);
      expect(app._socket).to.equal(MockWebSocket.instances[1]);
      expect(app.gameActionPending).to.equal(false);
      expect(app.toasts).to.deep.equal([
        {
          message: "Reconnecting to sync the game",
          variant: "error",
        },
      ]);
      expect(first.readyState).to.equal(MockWebSocket.CLOSED);
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  });

  it("keeps a game active when the socket reports a transport error", () => {
    const app = createApp();
    connectToGame(app, app.path);
    const socket = MockWebSocket.instances.at(-1);
    app.game = { seats: [] };

    socket.simulateError(new Error("network interrupted"));

    expect(app.path).to.equal("/cash/testgame");
    expect(app._activeGamePath).to.equal("/cash/testgame");
    expect(app._socket).to.equal(socket);
    expect(app.gameConnectionStatus).to.equal("connecting");
    expect(app.toasts).to.deep.equal([]);
  });

  it("redirects to the new tournament table when the backend sends a player move event", () => {
    const app = createApp("/mtt/mtt123/tables/table1");
    connectToGame(app, app.path);

    MockWebSocket.instances.at(-1).simulateMessage({
      type: "playerMoved",
      tournamentId: "mtt123",
      tableId: "table2",
      tableName: "Table 2",
    });

    expect(app.path).to.equal("/mtt/mtt123/tables/table2");
    expect(app.toasts).to.deep.equal([
      {
        message: "Moved to Table 2",
        variant: "info",
      },
    ]);
  });

  function createSeatedMttApp(path, ownTableId) {
    const app = createApp(path);
    app._mttTournamentId = "mtt123";
    app._mttView = {
      status: "running",
      currentPlayer: { status: "seated", tableId: ownTableId },
    };
    app._maybeRedirectMttRoute = () => maybeRedirectMttRoute(app);
    return app;
  }

  function simulateTournamentState(ownTableId) {
    MockWebSocket.instances.at(-1).simulateMessage({
      type: "tournamentState",
      tournament: {
        status: "running",
        currentPlayer: { status: "seated", tableId: ownTableId },
      },
    });
  }

  it("follows a reseat whose move event was missed while switching sockets", () => {
    // The player was redirected to table1, then reseated at table2 before the
    // table1 socket subscribed, so the playerMoved event reached no socket.
    // The new socket only receives the current tournament state.
    const app = createSeatedMttApp("/mtt/mtt123/tables/table1", "table1");
    connectToGame(app, app.path);

    simulateTournamentState("table2");

    expect(app.path).to.equal("/mtt/mtt123/tables/table2");
  });

  it("keeps a player watching another table when their own table changes", () => {
    const app = createSeatedMttApp("/mtt/mtt123/tables/table3", "table1");
    connectToGame(app, app.path);

    simulateTournamentState("table2");

    expect(app.path).to.equal("/mtt/mtt123/tables/table3");
  });

  for (const path of ["/sitngo/sng123", "/mtt/mtt123/tables/table1"]) {
    it(`announces each new blind level once at ${path}`, () => {
      const app = createApp(path);
      connectToGame(app, path);
      const socket = MockWebSocket.instances.at(-1);
      const game = gameView({
        tournament: { level: 1, onBreak: false },
        blinds: { small: 1000, big: 2000, ante: 0 },
      });
      socket.simulateMessage(game);
      expect(app.toasts).to.deep.equal([]);

      const nextLevel = gameView({
        tournament: { level: 2, onBreak: false },
        blinds: { small: 1500, big: 3000, ante: 0 },
      });
      socket.simulateMessage(nextLevel);
      expect(app.toasts).to.deep.equal([
        {
          message: "Level 2 · Blinds $15/$30",
          variant: "info",
        },
      ]);
      expect(app.game).to.deep.equal(nextLevel);

      app.toasts = [];
      socket.simulateMessage(nextLevel);
      socket.simulateMessage({
        ...nextLevel,
        tournament: { level: 2, onBreak: true },
      });
      expect(app.toasts).to.deep.equal([]);

      socket.simulateMessage(
        gameView({
          tournament: { level: 3, onBreak: false },
          blinds: { small: 2000, big: 4000, ante: 500 },
        }),
      );
      expect(app.toasts).to.deep.equal([
        {
          message: "Level 3 · Blinds $20/$40 · Ante $5",
          variant: "info",
        },
      ]);
    });
  }

  it("does not announce levels on reconnect or when moving to another table", () => {
    const app = createApp("/mtt/mtt123/tables/table1");
    connectToGame(app, app.path);
    const game = gameView({
      tournament: { level: 2 },
      blinds: { small: 1500, big: 3000, ante: 0 },
    });
    MockWebSocket.instances.at(-1).simulateMessage(game);
    MockWebSocket.instances.at(-1).close();
    reconnectIfNeeded(app);
    MockWebSocket.instances.at(-1).simulateMessage({
      ...game,
      tournament: { level: 3 },
    });
    expect(app.toasts).to.deep.equal([]);

    MockWebSocket.instances.at(-1).simulateMessage({
      type: "playerMoved",
      tournamentId: "mtt123",
      tableId: "table2",
      tableName: "Table 2",
    });
    connectToGame(app, app.path);
    MockWebSocket.instances.at(-1).simulateMessage({
      ...game,
      tournament: { level: 4 },
    });
    expect(app.toasts).to.deep.equal([
      {
        message: "Moved to Table 2",
        variant: "info",
      },
    ]);
  });

  it("does not announce cash blind changes or levels while viewing history", () => {
    const app = createApp();
    connectToGame(app, app.path);
    const socket = MockWebSocket.instances.at(-1);
    socket.simulateMessage(
      gameView({ blinds: { small: 100, big: 200, ante: 0 } }),
    );
    socket.simulateMessage(
      gameView({ blinds: { small: 200, big: 400, ante: 0 } }),
    );
    expect(app.toasts).to.deep.equal([]);

    app.path = "/sitngo/sng123";
    connectToGame(app, app.path);
    const tournamentSocket = MockWebSocket.instances.at(-1);
    const game = gameView({
      tournament: { level: 1 },
      blinds: { small: 1000, big: 2000, ante: 0 },
    });
    tournamentSocket.simulateMessage(game);
    app.path = "/history/sng123";
    tournamentSocket.simulateMessage({
      ...game,
      tournament: { level: 2 },
    });
    expect(app.toasts).to.deep.equal([]);
  });

  describe("turn alert away from the table", () => {
    const originalVibrate = Object.getOwnPropertyDescriptor(
      navigator,
      "vibrate",
    );
    /** @type {number[]} */
    let vibrations;

    beforeEach(() => {
      vibrations = [];
      Object.defineProperty(navigator, "vibrate", {
        configurable: true,
        value: (pattern) => vibrations.push(Number(pattern)),
      });
    });

    afterEach(() => {
      if (originalVibrate) {
        Object.defineProperty(navigator, "vibrate", originalVibrate);
      } else {
        delete navigator.vibrate;
      }
    });

    for (const path of ["/avatar", "/history/testgame"]) {
      it(`alerts a player at ${path} once when it becomes their turn`, () => {
        const app = createApp();
        connectToGame(app, app.path);
        const socket = MockWebSocket.instances.at(-1);
        socket.simulateMessage(turnView(0));
        app.path = path;

        // Spectating between hands: no seat of their own and no one acting.
        socket.simulateMessage(gameView());
        expect(vibrations).to.deep.equal([]);

        socket.simulateMessage(turnView(1));
        socket.simulateMessage(turnView(1));
        expect(vibrations).to.deep.equal([120]);

        socket.simulateMessage(turnView(0));
        socket.simulateMessage(turnView(1));
        expect(vibrations).to.deep.equal([120, 120]);
      });
    }

    it("leaves the alert to the table while it is shown", () => {
      const app = createApp();
      connectToGame(app, app.path);
      const socket = MockWebSocket.instances.at(-1);
      socket.simulateMessage(turnView(0));
      socket.simulateMessage(turnView(1));
      expect(vibrations).to.deep.equal([]);
    });
  });
});
