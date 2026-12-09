import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import {
  OriginalFetch,
  MockWebSocket,
  createMockGameWithPlayers,
} from "./setup.js";
import { createMockUser } from "./app-test-helpers.js";
import "../../src/frontend/app.js";

/** @param {(url: string) => Promise<unknown>} answer */
async function renderAppAtTable(answer) {
  MockWebSocket.instances = [];
  /** @type {string[]} */
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(url);
    return answer(url);
  };
  history.replaceState({}, "", "/cash/testgame");
  const element = await fixture(html`<phg-app></phg-app>`);
  return { element, fetched };
}

/**
 * @param {HTMLElement} element
 * @param {"alert"|"status"} role
 */
function toastTexts(element, role) {
  return [...element.querySelectorAll(`phg-toasts [role="${role}"]`)].map(
    (toast) => toast.textContent.trim(),
  );
}

const answerWithUser = async (url) =>
  url === "/api/users/me"
    ? { ok: true, json: async () => createMockUser() }
    : { ok: false };

describe("phg-app events from the page", () => {
  afterEach(() => {
    globalThis.fetch = OriginalFetch;
    history.replaceState({}, "", "/");
    MockWebSocket.instances = [];
  });

  describe("connected to a table", () => {
    let element;
    let socket;

    beforeEach(async () => {
      ({ element } = await renderAppAtTable(answerWithUser));
      await waitUntil(() => MockWebSocket.instances.length === 1);
      socket = MockWebSocket.instances[0];
    });

    it("sends sitting out to the server and says it applies after the hand", async () => {
      socket.simulateMessage(createMockGameWithPlayers());
      const findSitOut = () =>
        [...element.querySelectorAll("phg-navigation-drawer button")].find(
          (button) => button.textContent.includes("Sit Out"),
        );
      await waitUntil(findSitOut);
      const sitOut = findSitOut();

      sitOut.click();
      await element.updateComplete;

      expect(socket.sent.map(({ action }) => action)).to.deep.equal(["sitOut"]);
      await waitUntil(() => toastTexts(element, "status").length > 0);
      expect(toastTexts(element, "status")).to.deep.equal([
        "You will sit out after this hand",
      ]);
    });

    for (const [moment, event] of [
      [
        "the page returns from the back-forward cache",
        new PageTransitionEvent("pageshow", { persisted: true }),
      ],
      ["the network comes back", new Event("online")],
    ]) {
      it(`checks the connection is alive when ${moment}`, () => {
        window.dispatchEvent(event);

        expect(socket.sent.map(({ action }) => action)).to.deep.equal(["ping"]);
      });
    }

    it("closes the connection for good when removed from the page", async () => {
      element.remove();
      await element.updateComplete;

      expect(socket.readyState).to.equal(MockWebSocket.CLOSED);
      expect(MockWebSocket.instances).to.deep.equal([socket]);
    });

    it("leaves the connection alone on a page shown for the first time", () => {
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: false }),
      );

      expect(socket.sent).to.deep.equal([]);
    });
  });

  it("loads the profile and joins the table when the network comes back", async () => {
    let online = false;
    const { element, fetched } = await renderAppAtTable(async (url) => {
      if (url === "/api/users/me" && !online) {
        throw new TypeError("Failed to fetch");
      }
      return answerWithUser(url);
    });
    await waitUntil(() => toastTexts(element, "alert").length > 0);
    expect(toastTexts(element, "alert")).to.deep.equal([
      "Unable to load profile",
    ]);
    expect(fetched).to.include("/api/client-errors");
    expect(MockWebSocket.instances).to.deep.equal([]);

    online = true;
    window.dispatchEvent(new Event("online"));

    await waitUntil(() => MockWebSocket.instances.length === 1);
    expect(MockWebSocket.instances[0].url).to.include("/cash/testgame");
  });
});
