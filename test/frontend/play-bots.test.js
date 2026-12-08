import { expect, fixture, html, oneEvent, waitUntil } from "@open-wc/testing";
import { OriginalFetch } from "./setup.js";
import "../../src/frontend/play-bots.js";

describe("phg-play-bots", () => {
  afterEach(() => {
    globalThis.fetch = OriginalFetch;
  });

  it("moves to the new bot table", async () => {
    globalThis.fetch = async () =>
      Response.json({ id: "bots123", type: "bots" });
    const element = document.createElement("phg-play-bots");

    const navigated = oneEvent(element, "navigate");
    document.body.append(element);
    const event = await navigated;
    element.remove();

    expect(event.detail).to.deep.equal({
      path: "/learn/bots/bots123",
      replace: true,
    });
  });

  for (const [answer, response, message] of [
    [
      "the server's reason",
      () =>
        Response.json(
          { error: "The bots are not available right now" },
          { status: 503 },
        ),
      "The bots are not available right now. Please try again later.",
    ],
    [
      "a generic reason when a proxy answers without JSON",
      () => new Response("<html>Bad Gateway</html>", { status: 502 }),
      "Could not open a bot table. Please try again later.",
    ],
  ]) {
    it(`says ${answer} when no table opens`, async () => {
      globalThis.fetch = async () => response();

      const element = await fixture(html`<phg-play-bots></phg-play-bots>`);
      await waitUntil(() => element.querySelector('[role="alert"]'));

      expect(element.querySelector('[role="alert"]').textContent).to.equal(
        message,
      );
    });
  }
});
