import { fixture, expect, html, oneEvent } from "@open-wc/testing";
import "../../src/frontend/mtt-lobby.js";
import { createFakeClock } from "./fake-clock.js";
import { rendered } from "./rendered.js";
import { createTournamentView } from "./mtt-lobby-test-helpers.js";

const TOURNAMENT_URL = `${window.location.origin}/mtt/mtt123`;

async function renderLobby() {
  return fixture(html`
    <phg-mtt-lobby
      tournament-id="mtt123"
      .tournament=${createTournamentView()}
    ></phg-mtt-lobby>
  `);
}

function findButton(element, label) {
  return [...element.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === label,
  );
}

describe("phg-mtt-lobby links", () => {
  afterEach(() => {
    delete navigator.clipboard;
    delete navigator.share;
  });

  it("returns to this tournament's lobby from the drawer", async () => {
    const element = await renderLobby();

    const navigation = oneEvent(element, "navigate");
    findButton(element, "Lobby").click();

    expect((await navigation).detail).to.deep.equal({
      path: "/mtt/mtt123",
      allowMttLobby: true,
    });
  });

  it("copies this tournament's link and confirms it for two seconds", async () => {
    const copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => copied.push(text) },
    });
    const element = await renderLobby();
    const button = findButton(element.querySelector("main"), "Copy Link");
    const label = () => button.textContent.trim();
    const clock = createFakeClock();
    try {
      button.click();
      await rendered(element, () => label() === "Copied!");
      expect(copied).to.deep.equal([TOURNAMENT_URL]);

      clock.advance(1999);
      await element.updateComplete;
      expect(label()).to.equal("Copied!");

      clock.advance(1);
      await element.updateComplete;
      expect(label()).to.equal("Copy Link");
    } finally {
      clock.restore();
    }
  });

  it("shares this tournament's link", async () => {
    const shared = [];
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: (data) => shared.push(data),
    });
    const element = await renderLobby();

    findButton(element.querySelector("main"), "Share").click();

    expect(shared).to.deep.equal([
      { title: "Join my poker tournament", url: TOURNAMENT_URL },
    ]);
  });
});
