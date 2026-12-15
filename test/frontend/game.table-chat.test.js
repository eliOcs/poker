import { fixture, expect, html } from "@open-wc/testing";
import { createMockGameState, mockOccupiedSeat } from "./setup.js";

const TABLE_LOG = [
  { id: 1, kind: "chat", seat: 1, name: "Alice", message: "good luck" },
  { id: 2, kind: "emote", seat: 2, name: undefined, emoji: "😂" },
];

/**
 * @param {Element} root
 * @param {string} label
 */
const findButton = (root, label) =>
  [...root.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === label,
  );

describe("phg-game table chat", () => {
  let element;

  async function renderTable() {
    element = await fixture(html`<phg-game game-id="test123"></phg-game>`);
    element.game = createMockGameState({
      seats: [{ ...mockOccupiedSeat, isActing: false, actions: [] }],
    });
    element.tableLog = TABLE_LOG;
    await element.updateComplete;
  }

  const chat = () => element.querySelector("phg-table-chat");

  async function click(root, label) {
    findButton(root, label).click();
    await element.updateComplete;
    await chat()?.updateComplete;
  }

  // A hidden page skips rendering updates, which fire media query changes.
  const originalMatchMedia = window.matchMedia;
  let layout;

  beforeEach(() => {
    localStorage.clear();
    layout = Object.assign(new EventTarget(), { matches: false });
    window.matchMedia = () => layout;
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    localStorage.clear();
  });

  describe("over the actions", () => {
    beforeEach(async () => {
      await renderTable();
      await click(element, "Open chat");
    });

    it("opens on request and shows who said what", () => {
      expect(
        [...chat().querySelectorAll("li")].map((li) =>
          li.textContent.replace(/\s+/g, " ").trim(),
        ),
      ).to.deep.equal(["Alice: good luck", "Seat 3: 😂"]);
    });

    it("closes back to its button", async () => {
      await click(chat(), "Close chat");

      expect(chat()).to.equal(null);
      expect(findButton(element, "Open chat")).to.exist;
    });

    it("keeps following the log, unless scrolled back to read", async () => {
      const log = chat().querySelector(".table-chat__log");
      const entry = (id) => ({ id, kind: "chat", seat: 1, message: `${id}` });
      element.tableLog = Array.from({ length: 30 }, (_, i) => entry(i + 1));
      await element.updateComplete;
      await chat().updateComplete;
      expect(log.scrollTop + log.clientHeight).to.equal(log.scrollHeight);

      log.scrollTop = 0;
      element.tableLog = [...element.tableLog, entry(31)];
      await element.updateComplete;
      await chat().updateComplete;
      expect(log.scrollTop).to.equal(0);
    });
  });

  describe("docked beside the actions", () => {
    it("is open by default, and docks open as the window widens", async () => {
      await renderTable();
      expect(chat()).to.equal(null);

      layout.matches = true;
      layout.dispatchEvent(
        new MediaQueryListEvent("change", { matches: true }),
      );
      await element.updateComplete;

      expect(chat()).to.exist;
    });

    it("stays as the player last left it", async () => {
      layout.matches = true;
      await renderTable();
      await click(chat(), "Close chat");

      await renderTable();
      expect(chat()).to.equal(null);
      await click(element, "Open chat");

      await renderTable();
      expect(chat()).to.exist;
    });
  });
});
