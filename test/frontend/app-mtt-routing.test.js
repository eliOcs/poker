import { expect, fixture, html, waitUntil } from "@open-wc/testing";
import {
  performMttAction,
  renameMttTournament,
  resolveMttRedirectPath,
} from "../../src/frontend/app-mtt-routing.js";
import { MockWebSocket, OriginalFetch } from "./setup.js";
import {
  createMockTournamentView,
  createMockUser,
} from "./app-test-helpers.js";
import "../../src/frontend/app.js";

function createRunningMttApp() {
  return {
    path: "/mtt/mtt123/tables/table2",
    _allowMttLobby: false,
    _mttTournamentId: "mtt123",
    toasts: [],
    _mttView: {
      status: "running",
      currentPlayer: {
        tableId: "table1",
      },
    },
  };
}

describe("app-mtt-routing", () => {
  const originalLocation = window.location.href;

  afterEach(() => {
    globalThis.fetch = OriginalFetch;
    history.replaceState({}, "", originalLocation);
    MockWebSocket.instances = [];
  });

  it("redirects from the tournament lobby into the assigned table", () => {
    const app = createRunningMttApp();

    const redirectPath = resolveMttRedirectPath(app, app._mttView, {
      kind: "mtt",
      tournamentId: "mtt123",
    });

    expect(redirectPath).to.equal("/mtt/mtt123/tables/table1");
  });

  it("allows intentional navigation to another tournament table", () => {
    const app = createRunningMttApp();

    const redirectPath = resolveMttRedirectPath(app, app._mttView, {
      kind: "mtt_table",
      tournamentId: "mtt123",
      tableId: "table2",
    });

    expect(redirectPath).to.be.undefined;
  });

  it("shows feedback when late registration is queued", async () => {
    const app = createRunningMttApp();
    app.path = "/mtt/mtt123";
    app._setMttLobbyOverride = (allowMttLobby) => {
      app._allowMttLobby = allowMttLobby;
    };
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        status: "running",
        currentPlayer: { status: "registered", tableId: null },
      }),
    });

    await performMttAction(app, "register");

    expect(app.toasts).to.deep.equal([
      {
        message: "Registered. Waiting for a table.",
        variant: "info",
      },
    ]);
    expect(app.path).to.equal("/mtt/mtt123");
  });

  it("leaves assigned registration feedback to the player move flow", async () => {
    const app = createRunningMttApp();
    app.path = "/mtt/mtt123";
    app._allowMttLobby = true;
    app._setMttLobbyOverride = (allowMttLobby) => {
      app._allowMttLobby = allowMttLobby;
    };
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        status: "running",
        currentPlayer: { status: "seated", tableId: "table1" },
      }),
    });

    await performMttAction(app, "register");

    expect(app.toasts).to.deep.equal([]);
    expect(app.path).to.equal("/mtt/mtt123");
  });

  it("loads the lobby afresh when coming back from another page", async () => {
    globalThis.fetch = async (url) =>
      url === "/api/users/me"
        ? { ok: true, json: async () => createMockUser() }
        : { ok: false };
    const app = await fixture(html`<phg-app></phg-app>`);
    app.path = "/mtt/mtt123";
    await waitUntil(() => MockWebSocket.instances.length === 1);
    MockWebSocket.instances[0].simulateMessage({
      type: "tournamentState",
      tournament: createMockTournamentView(),
    });
    const lobbyText = () => app.querySelector("phg-mtt-lobby")?.textContent;
    await waitUntil(() => lobbyText()?.includes("Friday Deepstack"));

    app.path = "/about";
    await app.updateComplete;
    app.path = "/mtt/mtt123";

    await waitUntil(() => lobbyText()?.includes("Loading tournament lobby…"));
    expect(lobbyText()).to.not.include("Friday Deepstack");
    await waitUntil(() => MockWebSocket.instances.length === 2);
    MockWebSocket.instances[1].simulateMessage({
      type: "tournamentState",
      tournament: createMockTournamentView({ name: "Saturday game" }),
    });
    await waitUntil(() => lobbyText()?.includes("Saturday game"));
  });

  it("renames the tournament from the lobby's editable title", async () => {
    /** @type {{ url: string, method?: string, body?: string }[]} */
    const requests = [];
    globalThis.fetch = async (url, options) => {
      if (url === "/api/users/me") {
        return { ok: true, json: async () => createMockUser() };
      }
      requests.push({ url, method: options?.method, body: options?.body });
      return {
        ok: true,
        json: async () => createMockTournamentView({ name: "Saturday game" }),
      };
    };
    const app = await fixture(html`<phg-app></phg-app>`);
    app.path = "/mtt/mtt123";
    await waitUntil(() => MockWebSocket.instances.length > 0);
    MockWebSocket.instances.at(-1).simulateMessage({
      type: "tournamentState",
      tournament: createMockTournamentView(),
    });
    const lobby = () => app.querySelector("phg-mtt-lobby");
    await waitUntil(() => lobby()?.textContent.includes("Friday Deepstack"));

    lobby()
      .querySelector("phg-edit-label")
      .dispatchEvent(
        new CustomEvent("value-changed", {
          detail: { value: "Saturday game" },
          bubbles: true,
        }),
      );

    await waitUntil(() => lobby().textContent.includes("Saturday game"));
    expect(requests).to.deep.equal([
      {
        url: "/api/mtt/mtt123",
        method: "PUT",
        body: JSON.stringify({ name: "Saturday game" }),
      },
    ]);
  });

  for (const [request, send] of [
    ["a tournament action", (app) => app.performMttAction("register")],
    ["a rename", (app) => app.renameMttTournament("Saturday game")],
  ]) {
    it(`keeps the lobby and shows an error when ${request} answer cannot be read`, async () => {
      globalThis.fetch = async (url) =>
        url === "/api/users/me"
          ? { ok: true, json: async () => createMockUser() }
          : {
              ok: true,
              json: async () => {
                throw new SyntaxError("Unexpected end of JSON input");
              },
            };
      const app = await fixture(html`<phg-app></phg-app>`);
      app.path = "/mtt/mtt123";
      await waitUntil(() => MockWebSocket.instances.length > 0);
      MockWebSocket.instances.at(-1).simulateMessage({
        type: "tournamentState",
        tournament: createMockTournamentView(),
      });
      const showsTournament = () =>
        app
          .querySelector("phg-mtt-lobby")
          ?.textContent.includes("Friday Deepstack");
      await waitUntil(showsTournament);

      await send(app);
      await app.updateComplete;

      expect(showsTournament()).to.equal(true);
      expect(app.toasts).to.deep.equal([
        { message: "Unexpected end of JSON input", variant: "error" },
      ]);
    });
  }

  for (const [action, message] of [
    ["register", "Failed to register"],
    ["unregister", "Failed to unregister"],
    ["start", "Failed to start tournament"],
  ]) {
    it(`says the ${action} failed when a proxy answers without JSON`, async () => {
      const app = createRunningMttApp();
      globalThis.fetch = async () =>
        new Response("<html>Bad Gateway</html>", { status: 502 });

      await performMttAction(app, action);

      expect(app.toasts).to.deep.equal([{ message, variant: "error" }]);
    });
  }

  it("falls back to a generic rename error when a proxy answers without JSON", async () => {
    const app = createRunningMttApp();
    globalThis.fetch = async () =>
      new Response("<html>Bad Gateway</html>", { status: 502 });

    await renameMttTournament(app, "Friday game");

    expect(app.toasts).to.deep.equal([
      { message: "Failed to rename tournament", variant: "error" },
    ]);
  });

  it("shows the backend error for a stale late registration action", async () => {
    const app = createRunningMttApp();
    globalThis.fetch = async () => ({
      ok: false,
      json: async () => ({ error: "registration is closed" }),
    });

    await performMttAction(app, "register");

    expect(app.toasts).to.deep.equal([
      {
        message: "registration is closed",
        variant: "error",
      },
    ]);
  });
});
