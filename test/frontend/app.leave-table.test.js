import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import { sendMouse } from "@web/test-runner-commands";
import {
  OriginalFetch,
  MockWebSocket,
  createMockGameWithPlayers,
} from "./setup.js";
import { createMockUser } from "./app-test-helpers.js";
import "../../src/frontend/app.js";

/**
 * Presses Back as a user would. A page may hold a traversal only after user
 * activation, which a synthetic click does not grant.
 */
async function pressBack() {
  await sendMouse({ type: "click", position: [1, 1] });
  const { committed, finished } = navigation.back();
  void Promise.allSettled([committed, finished]);
}

describe("phg-app leaving a seat with Back", () => {
  let element;

  beforeEach(async () => {
    MockWebSocket.instances = [];
    globalThis.fetch = async (url) =>
      url === "/api/users/me"
        ? { ok: true, json: async () => createMockUser() }
        : { ok: false };
    history.replaceState({}, "", "/release-notes");
    element = await fixture(html`<phg-app></phg-app>`);
    await waitUntil(() => element.user);
    element.dispatchEvent(
      new CustomEvent("navigate", { detail: { path: "/cash/testgame" } }),
    );
    await waitUntil(() => MockWebSocket.instances.length === 1);
    MockWebSocket.instances[0].simulateMessage(createMockGameWithPlayers());
    await element.updateComplete;
  });

  afterEach(() => {
    globalThis.fetch = OriginalFetch;
    history.replaceState({}, "", "/");
    MockWebSocket.instances = [];
  });

  const dialog = () => element.querySelector("phg-modal dialog");
  /** @param {string} label */
  const dialogButton = (label) =>
    [...dialog().querySelectorAll("button")].find(
      (button) => button.textContent.trim() === label,
    );

  it("asks first and stays at the table", async () => {
    await pressBack();
    await waitUntil(dialog, "asks before leaving");
    expect(dialog().textContent).to.include("Leave the table?");

    dialogButton("Stay").click();
    await element.updateComplete;

    expect(dialog()).to.equal(null);
    expect(window.location.pathname).to.equal("/cash/testgame");
  });

  it("leaves once confirmed", async () => {
    await pressBack();
    await waitUntil(dialog, "asks before leaving");

    dialogButton("Leave").click();

    await waitUntil(() => window.location.pathname === "/release-notes");
    await waitUntil(() => element.querySelector("phg-release-notes"));
    expect(dialog()).to.equal(null);
    expect(MockWebSocket.instances[0].readyState).to.equal(
      MockWebSocket.CLOSED,
    );
  });

  it("says when the browser refuses to leave, then asks again", async () => {
    await pressBack();
    await waitUntil(dialog, "asks before leaving");
    const refusal = new DOMException("Navigation was aborted", "AbortError");
    navigation.traverseTo = () => ({
      committed: Promise.reject(refusal),
      finished: Promise.reject(refusal),
    });
    try {
      dialogButton("Leave").click();
      await waitUntil(
        () => element.querySelector("phg-toasts [role=alert]"),
        "reports the failure",
      );
    } finally {
      delete navigation.traverseTo;
    }

    expect(
      element.querySelector("phg-toasts [role=alert]").textContent.trim(),
    ).to.equal("Unable to leave the table");
    expect(window.location.pathname).to.equal("/cash/testgame");
    await pressBack();
    await waitUntil(dialog, "asks again");
  });
});
