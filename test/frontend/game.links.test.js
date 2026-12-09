import { fixture, expect, html } from "@open-wc/testing";
import { createMockGameState } from "./setup.js";
import { createFakeClock } from "./fake-clock.js";
import { rendered } from "./rendered.js";

/**
 * @param {Element} root
 * @param {string} label
 */
const findDrawerButton = (root, label) =>
  [...root.querySelectorAll("phg-navigation-drawer button")].find(
    (button) => button.textContent.trim() === label,
  );

describe("phg-game links", () => {
  const originalConsoleError = console.error;
  let logged;

  beforeEach(() => {
    logged = [];
    console.error = (...args) => logged.push(args);
  });

  afterEach(() => {
    console.error = originalConsoleError;
    delete navigator.clipboard;
    delete navigator.share;
  });

  async function renderTable(kind = "cash") {
    const element = await fixture(html`<phg-game game-id="t1"></phg-game>`);
    if (kind === "mtt") {
      element.gameKind = "mtt";
      element.tournamentId = "mtt123";
    }
    element.game = createMockGameState();
    await element.updateComplete;
    return element;
  }

  it("copies the table link and confirms it for two seconds", async () => {
    const copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => copied.push(text) },
    });
    const element = await renderTable();
    const clock = createFakeClock();
    try {
      findDrawerButton(element, "Copy Link").click();
      await rendered(element, () => findDrawerButton(element, "Copied!"));
      expect(copied).to.deep.equal([window.location.href]);

      clock.advance(1999);
      await element.updateComplete;
      expect(findDrawerButton(element, "Copied!")).not.to.equal(undefined);

      clock.advance(1);
      await element.updateComplete;
      expect(findDrawerButton(element, "Copy Link")).not.to.equal(undefined);
    } finally {
      clock.restore();
    }
  });

  it("logs a copy the browser refuses and keeps offering it", async () => {
    const refusal = new DOMException("Denied", "NotAllowedError");
    let written;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => {
          written = Promise.reject(refusal);
          return written;
        },
      },
    });
    const element = await renderTable();

    findDrawerButton(element, "Copy Link").click();
    await written.catch(() => {});
    await element.updateComplete;

    expect(logged).to.deep.equal([["Failed to copy:", refusal]]);
    expect(findDrawerButton(element, "Copy Link")).not.to.equal(undefined);
  });

  it("offers no Share item where the browser cannot share", async () => {
    const element = await renderTable();

    expect(findDrawerButton(element, "Share")).to.equal(undefined);
  });

  for (const kind of ["cash", "mtt"]) {
    it(`shares the link of a ${kind} table`, async () => {
      const shared = [];
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async (data) => shared.push(data),
      });
      const element = await renderTable(kind);

      findDrawerButton(element, "Share").click();

      expect(shared).to.deep.equal([
        { title: "Join my poker game", url: window.location.href },
      ]);
    });
  }

  it("logs a share that does not complete", async () => {
    const cancel = new DOMException("Share canceled", "AbortError");
    let shared;
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: () => {
        shared = Promise.reject(cancel);
        return shared;
      },
    });
    const element = await renderTable();

    findDrawerButton(element, "Share").click();
    await shared.catch(() => {});

    expect(logged).to.deep.equal([["Failed to share:", cancel]]);
  });
});
