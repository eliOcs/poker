import { expect } from "@open-wc/testing";
import { MockWebSocket } from "./fixtures/index.js";
import { WS_CLOSE_GAME_NOT_FOUND } from "../../src/shared/ws-close-codes.js";
import {
  connectToGame,
  resumeConnectionIfNeeded,
} from "../../src/frontend/app-websocket.js";

function createApp(path = "/learn/bots/bot123") {
  return {
    path,
    toasts: [],
    game: undefined,
    socialAction: undefined,
    gameConnectionStatus: "disconnected",
    gameActionPending: false,
    _pendingGameActionId: undefined,
    _pendingGameActionTimeoutId: undefined,
    _activeGameId: undefined,
    _activeGamePath: undefined,
    _socket: undefined,
    _socketHealthCheck: undefined,
    _reconnectTimeoutId: undefined,
    _reconnectAttempt: 0,
    _awaitingGameSnapshot: false,
    _mttView: undefined,
    _historyListRefreshNonce: 0,
    _intentionalSocketCloses: new WeakSet(),
    _setMttLobbyOverride(allowMttLobby) {
      this._allowMttLobby = allowMttLobby;
    },
  };
}

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  /** @type {Map<number, { callback: () => void, runAt: number }>} */
  const timers = new Map();
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;

  globalThis.setTimeout = (callback, delay = 0) => {
    const id = nextId;
    nextId += 1;
    timers.set(id, { callback, runAt: now + delay });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };

  return {
    advance(ms) {
      const target = now + ms;
      while (true) {
        let nextIdToRun;
        let nextTimer;
        for (const [id, timer] of timers) {
          if (
            timer.runAt <= target &&
            (!nextTimer || timer.runAt < nextTimer.runAt)
          ) {
            nextIdToRun = id;
            nextTimer = timer;
          }
        }
        if (nextIdToRun === undefined || !nextTimer) break;
        timers.delete(nextIdToRun);
        now = nextTimer.runAt;
        nextTimer.callback();
      }
      now = target;
    },
    restore() {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    },
  };
}

describe("app-websocket reconnection and missing games", () => {
  const OriginalWebSocket = globalThis.WebSocket;
  const originalLocation = window.location.href;

  function interceptTestNavigation(event) {
    if (event.canIntercept) event.intercept({ handler() {} });
  }

  beforeEach(() => {
    window.navigation.addEventListener("navigate", interceptTestNavigation);
    MockWebSocket.instances = [];
    globalThis.WebSocket = MockWebSocket;
  });

  afterEach(() => {
    window.navigation.removeEventListener("navigate", interceptTestNavigation);
    history.replaceState({}, "", originalLocation);
    globalThis.WebSocket = OriginalWebSocket;
  });

  it("keeps the bot table and backs off instead of navigating away on 1006 closes", () => {
    const app = createApp("/learn/bots/bot123");
    const clock = createFakeClock();

    try {
      connectToGame(app, app.path);
      const first = MockWebSocket.instances.at(-1);
      const snapshot = { hand: {}, seats: [], handNumber: 4 };
      first.simulateMessage(snapshot);

      first.simulateClose(1006);
      expect(app.path).to.equal("/learn/bots/bot123");
      expect(app.game).to.deep.equal(snapshot);

      clock.advance(999);
      expect(MockWebSocket.instances).to.have.length(1);
      clock.advance(1);
      expect(MockWebSocket.instances).to.have.length(2);
      expect(app.game).to.deep.equal(snapshot);

      MockWebSocket.instances.at(-1).simulateClose(1006);
      expect(app.path).to.equal("/learn/bots/bot123");
      expect(app.game).to.deep.equal(snapshot);
      expect(app.toasts).to.deep.equal([]);

      clock.advance(1999);
      expect(MockWebSocket.instances).to.have.length(2);

      resumeConnectionIfNeeded(app);
      expect(MockWebSocket.instances).to.have.length(3);
      const resumed = MockWebSocket.instances.at(-1);
      resumed.onopen();
      resumed.simulateClose(1006);

      clock.advance(999);
      expect(MockWebSocket.instances).to.have.length(3);
      clock.advance(1);
      expect(MockWebSocket.instances).to.have.length(4);
    } finally {
      clock.restore();
    }
  });

  it("restarts a stuck connecting socket when resuming the tab", () => {
    const app = createApp("/learn/bots/bot123");
    connectToGame(app, app.path);
    const first = MockWebSocket.instances.at(-1);
    first.readyState = MockWebSocket.CONNECTING;

    resumeConnectionIfNeeded(app);

    expect(MockWebSocket.instances).to.have.length(2);
    expect(first.readyState).to.equal(MockWebSocket.CLOSED);
  });

  for (const [answered, connections] of [
    [["earlier"], 2],
    [["earlier", "latest"], 1],
  ]) {
    it(`after two overlapping resume checks, answering ${answered.join(" then ")} leaves ${connections} connection(s)`, () => {
      const clock = createFakeClock();
      try {
        const app = createApp();
        connectToGame(app, app.path);
        const socket = MockWebSocket.instances[0];
        resumeConnectionIfNeeded(app);
        resumeConnectionIfNeeded(app);
        const [earlier, latest] = socket.sent.map(({ pingId }) => pingId);
        const pingIds = { earlier, latest };

        for (const check of answered) {
          socket.simulateMessage({ type: "pong", pingId: pingIds[check] });
        }
        clock.advance(1500);

        expect(MockWebSocket.instances).to.have.length(connections);
      } finally {
        clock.restore();
      }
    });
  }

  it("opens a fresh bot table when the server closes with WS_CLOSE_GAME_NOT_FOUND", () => {
    const app = createApp("/learn/bots/bot123");
    connectToGame(app, app.path);

    MockWebSocket.instances.at(-1).simulateClose(WS_CLOSE_GAME_NOT_FOUND);

    expect(app.path).to.equal("/learn/bots");
    expect(app.toasts).to.deep.equal([
      { message: "That bot table has ended", variant: "info" },
    ]);
  });

  it("redirects to home when the server closes a cash table with WS_CLOSE_GAME_NOT_FOUND", () => {
    const app = createApp("/cash/missing1");
    connectToGame(app, app.path);

    MockWebSocket.instances.at(-1).simulateClose(WS_CLOSE_GAME_NOT_FOUND);

    expect(app.path).to.equal("/");
    expect(app.toasts).to.deep.equal([
      { message: "Game not found", variant: "error" },
    ]);
  });
});
