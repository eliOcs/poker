import { fixture, expect, html, oneEvent, waitUntil } from "@open-wc/testing";
import { OriginalFetch, MockWebSocket, createMockGameState } from "./setup.js";
import {
  createMockTournamentView,
  createMockUser,
} from "./app-test-helpers.js";
import "../../src/frontend/app.js";

describe("phg-app", () => {
  afterEach(() => {
    globalThis.fetch = OriginalFetch;
    history.replaceState({}, "", "/");
    MockWebSocket.instances = [];
  });

  describe("SPA routes", () => {
    it("establishes the user session before connecting to a direct game route", async () => {
      history.replaceState({}, "", "/cash/testgame");
      let resolveUser = () => {};
      const userResponse = new Promise((resolve) => {
        resolveUser = resolve;
      });
      globalThis.fetch = async (url) => {
        if (url === "/api/users/me") return userResponse;
        return { ok: false };
      };

      const element = await fixture(html`<phg-app></phg-app>`);
      await element.updateComplete;

      expect(MockWebSocket.instances).to.have.length(0);

      resolveUser({
        ok: true,
        json: async () => createMockUser({ id: "u1", name: "Test" }),
      });
      await waitUntil(() => MockWebSocket.instances.length === 1);

      expect(MockWebSocket.instances[0].url).to.include("/cash/testgame");

      element.path = "/release-notes";
      await element.updateComplete;
    });

    it("redirects from the landing page into the active game from the user payload", async () => {
      MockWebSocket.instances = [];
      globalThis.fetch = async (url) => {
        if (url === "/api/users/me") {
          return {
            ok: true,
            json: async () =>
              createMockUser({
                id: "u1",
                name: "Test",
                activeGamePath: "/cash/testgame",
              }),
          };
        }
        return { ok: false };
      };

      const element = await fixture(html`<phg-app></phg-app>`);

      await waitUntil(() => element.path === "/cash/testgame");

      expect(MockWebSocket.instances).to.have.length(1);
      expect(MockWebSocket.instances[0].url).to.include("/cash/testgame");
    });

    for (const [path, page] of [
      ["/release-notes", "phg-release-notes"],
      ["/about", "phg-about"],
      ["/mtt", "phg-tournaments"],
      ["/learn", "phg-learn-modes"],
      ["/learn/bots", "phg-play-bots"],
    ]) {
      it(`renders ${page} inside the app shell at ${path}`, async () => {
        globalThis.fetch = async (url) =>
          url === "/api/users/me"
            ? { ok: true, json: async () => createMockUser() }
            : { ok: false };

        const element = await fixture(html`<phg-app></phg-app>`);
        element.path = path;
        await element.updateComplete;

        expect(element.querySelector(`phg-app-shell ${page}`)).to.exist;
      });
    }

    it("loads the help center inside the app shell, at its front page and its articles", async () => {
      globalThis.fetch = async (url) =>
        url === "/api/users/me"
          ? { ok: true, json: async () => createMockUser() }
          : { ok: false };
      const element = await fixture(html`<phg-app></phg-app>`);
      const heading = () =>
        element.querySelector("phg-app-shell phg-help h1")?.textContent;

      element.path = "/help";
      await waitUntil(() => heading() === "Help", "shows the front page");
      element.path = "/help/host-a-home-game";
      await waitUntil(
        () => heading() === "Host a home poker game online with friends",
        "shows the article",
      );
    });

    it("renders the avatar maker on its app route", async () => {
      globalThis.fetch = async (url) => {
        if (url.match(/\/api\/users\/me$/)) {
          return {
            ok: true,
            json: async () => createMockUser({ id: "u1", name: "Test" }),
          };
        }
        return { ok: false };
      };

      const element = await fixture(html`<phg-app></phg-app>`);
      element.path = "/avatar";
      await element.updateComplete;

      expect(element?.querySelector("phg-avatar-maker")).to.exist;
      expect(element?.querySelector("phg-app-shell")).to.exist;
      expect(element?.querySelector("phg-navigation-drawer")).to.not.exist;
    });

    it("handles normal app links without a document reload", async () => {
      globalThis.fetch = async (url) => {
        if (url.match(/\/api\/users\/me$/)) {
          return {
            ok: true,
            json: async () => createMockUser({ id: "u1", name: "Test" }),
          };
        }
        return { ok: false };
      };

      const element = await fixture(html`<phg-app></phg-app>`);
      await element.updateComplete;

      const shell = element?.querySelector("phg-app-shell");
      if (!shell) throw new Error("Expected app shell");
      const releaseNotesLink = Array.from(shell.querySelectorAll("a")).find(
        (link) => link.textContent.includes("Release Notes"),
      );
      if (!releaseNotesLink) throw new Error("Expected release notes link");

      releaseNotesLink.click();

      await waitUntil(() => element.path === "/release-notes");

      expect(window.location.pathname).to.equal("/release-notes");
      expect(element?.querySelector("phg-release-notes")).to.exist;
      expect(document.title).to.equal("Release notes | Pluton Poker");
    });

    it("leaves links within the page to the browser", async () => {
      globalThis.fetch = async (url) =>
        url === "/api/users/me"
          ? { ok: true, json: async () => createMockUser() }
          : { ok: false };
      history.replaceState({}, "", "/about");
      const element = await fixture(html`<phg-app></phg-app>`);
      const link = document.createElement("a");
      link.href = "#rules";
      element.append(link);
      // Only a fragment navigation the browser performs fires hashchange.
      const hashChanged = oneEvent(window, "hashchange");

      link.click();

      await hashChanged;
      expect(window.location.hash).to.equal("#rules");
      expect(element.path).to.equal("/about");
    });

    it("uses replace history for app links marked as replace", async () => {
      globalThis.fetch = async (url) => {
        if (url.match(/\/api\/users\/me$/)) {
          return {
            ok: true,
            json: async () => createMockUser({ id: "u1", name: "Test" }),
          };
        }
        return { ok: false };
      };

      const element = await fixture(html`<phg-app></phg-app>`);
      await element.updateComplete;
      history.pushState({}, "", "/replace-start");
      history.pushState({}, "", "/history/testgame/1");
      element.path = "/history/testgame/1";
      await element.updateComplete;

      const link = document.createElement("a");
      link.href = "/history/testgame/2";
      link.dataset.appHistory = "replace";
      link.textContent = "Hand 2";
      element?.append(link);

      link.click();

      await waitUntil(() => element.path === "/history/testgame/2");

      history.back();

      await waitUntil(() => window.location.pathname === "/replace-start");
    });

    it("renders the MTT lobby on tournament routes", async () => {
      MockWebSocket.instances = [];
      const fetchedUrls = [];
      globalThis.fetch = async (url) => {
        fetchedUrls.push(url);
        if (url === "/api/users/me") {
          return {
            ok: true,
            json: async () => createMockUser({ id: "u1", name: "Test" }),
          };
        }
        return { ok: false, json: async () => ({ error: "not found" }) };
      };

      const element = await fixture(html`<phg-app></phg-app>`);
      element.path = "/mtt/mtt123";
      await waitUntil(() => MockWebSocket.instances.length === 1);
      await waitUntil(() => element._mttTournamentId === "mtt123");
      const ws = MockWebSocket.instances.at(-1);
      ws.simulateMessage({
        type: "tournamentState",
        tournament: createMockTournamentView(),
      });
      await waitUntil(() => element?.querySelector("phg-mtt-lobby"));

      expect(element?.querySelector("phg-mtt-lobby")).to.exist;
      expect(ws.url).to.include("/mtt/mtt123");
      expect(fetchedUrls).to.not.include("/api/mtt/mtt123");
    });
  });

  describe("MTT routing", () => {
    it("keeps the user on the lobby after an explicit lobby navigation", async () => {
      globalThis.fetch = async (url) => {
        if (url === "/api/users/me") {
          return {
            ok: true,
            json: async () => createMockUser({ id: "u1", name: "Test" }),
          };
        }
        return { ok: false, json: async () => ({ error: "not found" }) };
      };

      const element = await fixture(html`<phg-app></phg-app>`);
      element.path = "/mtt/mtt123/tables/table1";
      await waitUntil(() => element._mttTournamentId === "mtt123");
      element._mttView = createMockTournamentView({
        status: "running",
        startedAt: "2026-03-14T10:05:00.000Z",
        tables: [
          {
            tableId: "table1",
            tableName: "Table 1",
            playerCount: 5,
            handNumber: 7,
            waiting: false,
            closed: false,
          },
        ],
        currentPlayer: {
          isOwner: false,
          status: "seated",
          tableId: "table1",
          seatIndex: 2,
        },
        actions: {
          canRegister: false,
          canUnregister: false,
          canStart: false,
        },
      });

      element.dispatchEvent(
        new CustomEvent("navigate", {
          detail: { path: "/mtt/mtt123", allowMttLobby: true },
          bubbles: true,
        }),
      );
      await element.updateComplete;
      element._maybeRedirectMttRoute();

      expect(element.path).to.equal("/mtt/mtt123");
    });
  });

  describe("WebSocket reconnection", () => {
    let element;

    beforeEach(async () => {
      MockWebSocket.instances = [];
      history.replaceState({}, "", "/");
      globalThis.fetch = async (url) => {
        if (url.match(/\/api\/users\/me$/))
          return {
            ok: true,
            json: async () => createMockUser({ id: "u1", name: "Test" }),
          };
        return { ok: false };
      };
      element = await fixture(html`<phg-app></phg-app>`);
      element.path = "/cash/testgame";
      await element.updateComplete;
    });

    afterEach(async () => {
      element.path = "/";
      await element.updateComplete;
    });

    it("reconnects after an unexpected close", async () => {
      const first = MockWebSocket.instances.at(-1);
      first.simulateClose(1001);

      await waitUntil(
        () => MockWebSocket.instances.length >= 2,
        "reconnects after the first backoff",
        { timeout: 3000 },
      );

      expect(MockWebSocket.instances.length).to.equal(2);
      expect(MockWebSocket.instances[1].url).to.include("testgame");
    });

    it("reconnects when page becomes visible with a closed socket", async () => {
      const first = MockWebSocket.instances.at(-1);
      first.simulateClose(1001);

      MockWebSocket.instances = [first];
      Object.defineProperty(document, "visibilityState", {
        value: "visible",
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));

      await waitUntil(() => MockWebSocket.instances.length >= 2);

      expect(MockWebSocket.instances.length).to.be.at.least(2);
      expect(MockWebSocket.instances.at(-1).url).to.include("testgame");
    });

    it("does not reconnect after navigating to a non-home route", async () => {
      const ws = MockWebSocket.instances.at(-1);
      ws.simulateClose(1001);

      element.path = "/release-notes";
      await element.updateComplete;

      const countAfterNav = MockWebSocket.instances.length;
      await new Promise((r) => setTimeout(r, 1500));

      expect(MockWebSocket.instances.length).to.equal(countAfterNav);
    });

    it("redirects back into the current game when navigating to the landing page", async () => {
      element.path = "/";
      await waitUntil(() => element.path === "/cash/testgame");

      expect(element.path).to.equal("/cash/testgame");
      expect(element._activeGamePath).to.equal("/cash/testgame");
    });

    it("ignores a stale lobby close after redirecting into an MTT table", async () => {
      MockWebSocket.instances = [];
      globalThis.fetch = async (url) => {
        if (url.match(/\/api\/users\/me$/)) {
          return {
            ok: true,
            json: async () => createMockUser({ id: "u1", name: "Test" }),
          };
        }
        return { ok: false };
      };

      const app = await fixture(html`<phg-app></phg-app>`);
      app.path = "/mtt/mtt123";
      await waitUntil(() => MockWebSocket.instances.length === 1);

      const lobbySocket = MockWebSocket.instances[0];
      lobbySocket.simulateMessage({
        type: "tournamentState",
        tournament: createMockTournamentView({
          status: "running",
          startedAt: "2026-03-14T10:05:00.000Z",
          tables: [
            {
              tableId: "table9",
              tableName: "Table 9",
              playerCount: 4,
              handNumber: 0,
              waiting: true,
              closed: false,
            },
          ],
          currentPlayer: {
            status: "seated",
            tableId: "table9",
            seatIndex: 2,
          },
          actions: {
            canUnregister: false,
            canStart: false,
          },
        }),
      });

      await waitUntil(() => app.path === "/mtt/mtt123/tables/table9");
      await waitUntil(() => MockWebSocket.instances.length === 2);

      lobbySocket.simulateClose(1000);
      await new Promise((resolve) => setTimeout(resolve, 1200));

      expect(MockWebSocket.instances.length).to.equal(2);
      expect(MockWebSocket.instances.at(-1).url).to.include(
        "/mtt/mtt123/tables/table9",
      );
    });
  });

  describe("WebSocket message routing", () => {
    it("does not overwrite game state with history events on game route", async () => {
      MockWebSocket.instances = [];
      globalThis.fetch = async (url) => {
        if (url.match(/\/api\/users\/me$/))
          return {
            ok: true,
            json: async () => createMockUser({ id: "u1", name: "Test" }),
          };
        return { ok: false };
      };

      const element = await fixture(html`<phg-app></phg-app>`);
      element.path = "/cash/testgame";
      await element.updateComplete;

      const ws = MockWebSocket.instances.at(-1);
      const initialGame = createMockGameState();
      ws.simulateMessage(initialGame);
      await element.updateComplete;

      expect(element.game).to.deep.equal(initialGame);

      ws.simulateMessage({
        type: "history",
        event: "handRecorded",
        handNumber: 1,
      });
      await element.updateComplete;

      expect(element.game).to.deep.equal(initialGame);
      expect(element.game?.type).to.equal(undefined);
    });
  });

  describe("frontend error reporting", () => {
    it("reports uncaught window errors with route and game context", async () => {
      /** @type {Array<{url: string, options: RequestInit|undefined}>} */
      const requests = [];
      globalThis.fetch = async (url, options) => {
        requests.push({ url, options });
        if (url === "/api/users/me") {
          return {
            ok: true,
            json: async () => createMockUser({ id: "u1", name: "Test" }),
          };
        }
        if (url === "/api/client-errors") {
          return { ok: true, json: async () => ({}) };
        }
        return { ok: false };
      };

      const element = await fixture(html`<phg-app></phg-app>`);
      history.pushState({}, "", "/cash/testgame");
      element.path = window.location.pathname;
      element._activeGameId = "testgame";
      element.gameConnectionStatus = "connected";

      // Mocha fails the test on any window error it sees.
      const mochaOnError = window.onerror;
      window.onerror = null;
      try {
        window.dispatchEvent(
          new ErrorEvent("error", {
            error: new Error("boom"),
            message: "boom",
            filename: "/src/frontend/index.js",
            lineno: 10,
            colno: 20,
          }),
        );
      } finally {
        window.onerror = mochaOnError;
      }
      await Promise.resolve();

      const report = requests.find(
        (request) => request.url === "/api/client-errors",
      );
      expect(report).to.exist;
      const payload = JSON.parse(String(report.options?.body));
      expect(payload.message).to.equal("boom");
      expect(payload.route).to.equal("/cash/testgame");
      expect(payload.gameId).to.equal("testgame");
      expect(payload.connectionStatus).to.equal("connected");
    });

    for (const [kind, reason, message] of [
      ["an error", new Error("async boom"), "async boom"],
      ["a string", "timed out", "timed out"],
      ["nothing", undefined, "Unhandled promise rejection"],
    ]) {
      it(`reports unhandled rejections with ${kind}`, async () => {
        /** @type {Array<{url: string, options: RequestInit|undefined}>} */
        const requests = [];
        globalThis.fetch = async (url, options) => {
          requests.push({ url, options });
          if (url === "/api/users/me") {
            return {
              ok: true,
              json: async () => createMockUser({ id: "u1", name: "Test" }),
            };
          }
          if (url === "/api/client-errors") {
            return { ok: true, json: async () => ({}) };
          }
          return { ok: false };
        };

        await fixture(html`<phg-app></phg-app>`);
        window.dispatchEvent(
          new PromiseRejectionEvent("unhandledrejection", {
            promise: Promise.resolve(),
            reason,
          }),
        );
        await Promise.resolve();

        const report = requests.find(
          (request) => request.url === "/api/client-errors",
        );
        const payload = JSON.parse(String(report.options?.body));
        expect(payload.type).to.equal("unhandledrejection");
        expect(payload.message).to.equal(message);
        expect(payload.source).to.equal("window.unhandledrejection");
      });
    }
  });
});
