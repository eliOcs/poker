import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import { MockWebSocket, OriginalFetch } from "./setup.js";
import "../../src/frontend/app.js";

describe("phg-app refused sign in", () => {
  const originalLocation = window.location.href;

  beforeEach(() => {
    MockWebSocket.instances = [];
  });

  afterEach(() => {
    globalThis.fetch = OriginalFetch;
    MockWebSocket.instances = [];
    history.replaceState({}, "", originalLocation);
  });

  it("shows why the server refused a sign-in and returns to where it began, taking no action there for the unchanged session", async () => {
    history.replaceState(
      {},
      "",
      "/auth/email-sign-in/callback?token=kept-token",
    );
    const refusal =
      "Your account already sits at a table where you sit as a guest. Leave that seat, then open the link again.";
    globalThis.fetch = async (url, options = {}) => {
      if (url.match(/\/api\/users\/me$/) && !options.method) {
        return {
          ok: true,
          json: async () => ({
            id: "guest1",
            name: "Guest",
            settings: { volume: 0.75, vibration: true },
          }),
        };
      }
      if (url === "/api/sign-in-links/verify" && options.method === "POST") {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            error: refusal,
            status: 409,
            returnPath: "/cash/sharedtable?action=register",
          }),
        };
      }
      return { ok: false };
    };

    const element = await fixture(html`<phg-app></phg-app>`);

    await waitUntil(
      () =>
        element
          .querySelector("phg-toasts .toast")
          ?.textContent.includes(refusal),
      { timeout: 2000 },
    );

    expect(window.location.pathname).to.equal("/cash/sharedtable");
    expect(window.location.search).to.equal("");
    await waitUntil(
      () =>
        MockWebSocket.instances.some((socket) =>
          String(socket.url).includes("sharedtable"),
        ),
      { timeout: 2000 },
    );
  });
});
