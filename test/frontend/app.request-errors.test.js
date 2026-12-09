import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import { OriginalFetch, MockWebSocket, createMockHandList } from "./setup.js";
import { createMockUser } from "./app-test-helpers.js";
import "../../src/frontend/app.js";

/** @param {HTMLElement} element */
function alertTexts(element) {
  return [...element.querySelectorAll("phg-toasts [role=alert]")].map((toast) =>
    toast.textContent.trim(),
  );
}

/**
 * @param {string} path
 * @param {(url: string) => Promise<unknown>} answer
 */
async function renderApp(path, answer) {
  globalThis.fetch = async (url) =>
    url === "/api/users/me"
      ? { ok: true, json: async () => createMockUser() }
      : answer(url);
  history.replaceState({}, "", path);
  return fixture(html`<phg-app></phg-app>`);
}

const notFound = async () => ({ ok: false });

describe("phg-app when a request fails", () => {
  afterEach(() => {
    globalThis.fetch = OriginalFetch;
    history.replaceState({}, "", "/");
    MockWebSocket.instances = [];
  });

  it("returns to the table it came from when its history cannot load", async () => {
    const element = await renderApp("/cash/testgame", notFound);
    await waitUntil(() => MockWebSocket.instances.length === 1);

    element.dispatchEvent(
      new CustomEvent("navigate", { detail: { path: "/history/testgame" } }),
    );
    await waitUntil(() => window.location.pathname === "/history/testgame");

    await waitUntil(() => alertTexts(element).length > 0);
    expect(alertTexts(element)).to.deep.equal(["Failed to load hand history"]);
    await waitUntil(() => window.location.pathname === "/cash/testgame");
  });

  it("goes home when a linked hand does not exist", async () => {
    const element = await renderApp("/history/testgame/9", async (url) =>
      url === "/api/history/testgame"
        ? {
            ok: true,
            json: async () => ({
              hands: createMockHandList(),
              playerId: "player1",
            }),
          }
        : { ok: false },
    );

    await waitUntil(() => alertTexts(element).length > 0);
    expect(alertTexts(element)).to.deep.equal(["Hand not found"]);
    await waitUntil(() => window.location.pathname === "/");
  });

  it("goes home when a linked player does not exist", async () => {
    const element = await renderApp("/players/nobody", notFound);

    await waitUntil(() => alertTexts(element).length > 0);
    expect(alertTexts(element)).to.deep.equal(["Player not found"]);
    await waitUntil(() => window.location.pathname === "/");
  });

  it("leaves a player profile for another page without looking anyone up", async () => {
    /** @type {string[]} */
    const fetched = [];
    const element = await renderApp("/players/user1", async (url) => {
      fetched.push(url);
      return {
        ok: true,
        json: async () => ({
          id: "user1",
          name: "Test",
          online: false,
          lastSeenAt: "2026-03-05T18:42:00.000Z",
          joinedAt: "2025-11-14T20:15:00.000Z",
          totalNetWinnings: 0,
          totalHands: 0,
          recentGames: [],
        }),
      };
    });
    await waitUntil(() => fetched.length === 1);

    element.path = "/about";
    await element.updateComplete;
    await element.updateComplete;

    expect(fetched).to.deep.equal(["/api/players/user1"]);
    expect(element.querySelector("phg-about h1").textContent).to.equal("About");
  });

  it("says the sign-in link was not sent when the server cannot be reached", async () => {
    const element = await renderApp("/", async () => {
      throw new TypeError("Failed to fetch");
    });

    element.dispatchEvent(
      new CustomEvent("request-sign-in", {
        detail: { email: "player@example.com" },
      }),
    );

    await waitUntil(() => alertTexts(element).length > 0);
    expect(alertTexts(element)).to.deep.equal(["Unable to send sign-in link"]);
  });
});
