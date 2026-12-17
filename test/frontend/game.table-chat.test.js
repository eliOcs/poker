import { fixture, expect, html, oneEvent, waitUntil } from "@open-wc/testing";
import { installFakeMicrophone } from "./fixtures/microphone.js";
import { MAX_VOICE_CLIP_BYTES } from "../../src/shared/voice-clip.js";
import { sendKeys } from "@web/test-runner-commands";
import {
  createMockGameState,
  mockOccupiedSeat,
  mockOpponentSeat,
} from "./setup.js";

const TALK = [{ action: "emote" }, { action: "chat" }];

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
    (button) =>
      button.textContent.trim() === label ||
      button.getAttribute("aria-label") === label,
  );

describe("phg-game table chat", () => {
  let element;
  let sent;

  /** The player sits at seat 0 unless only watching. */
  function tableView({ seated = true, actingSeat = 1 } = {}) {
    const ownSeat = { ...mockOccupiedSeat, actions: TALK };
    return createMockGameState({
      hand: { phase: "preflop", pots: [], currentBet: 50, actingSeat },
      seats: [seated ? ownSeat : mockOpponentSeat, mockOpponentSeat].map(
        (seat, index) => ({ ...seat, isActing: index === actingSeat }),
      ),
    });
  }

  async function renderTable({ seated = true } = {}) {
    element = await fixture(html`<phg-game game-id="test123"></phg-game>`);
    element.game = tableView({ seated });
    element.tableLog = TABLE_LOG;
    sent = [];
    element.addEventListener("game-action", (event) => sent.push(event.detail));
    await element.updateComplete;
  }

  const chat = () => element.querySelector("phg-table-chat");
  /** The emote and mic buttons, across from the chat's toggle */
  const corner = () => element.querySelector(".corner-talk-buttons");
  const input = () => chat().querySelector('input[name="message"]');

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

    it("sends a trimmed message on Enter and clears the line", async () => {
      input().focus();
      await sendKeys({ type: "  nice hand  " });
      await sendKeys({ press: "Enter" });

      expect(sent).to.deep.equal([{ action: "chat", message: "nice hand" }]);
      expect(input().value).to.equal("");
    });

    it("sends nothing for a blank message", async () => {
      input().value = "   ";
      await click(chat(), "Send");

      expect(sent).to.deep.equal([]);
    });

    it("sends the emote picked from the corner and closes the picker", async () => {
      await click(corner(), "Emote");
      await click(element.querySelector(".emote-grid"), "😎");

      expect(sent).to.deep.equal([{ action: "emote", emoji: "😎" }]);
      expect(element.querySelector(".emote-grid")).to.equal(null);
    });

    it("closes the emote picker without sending", async () => {
      await click(corner(), "Emote");
      await click(element.querySelector("phg-modal"), "Close");

      expect(element.querySelector(".emote-grid")).to.equal(null);
      expect(sent).to.deep.equal([]);
    });

    it("keeps the emote and mic out of it, at hand even while it is closed", async () => {
      expect(findButton(chat(), "Emote")).to.equal(undefined);
      await click(element, "Close chat");

      expect(findButton(corner(), "Emote")).to.not.equal(undefined);
      expect(findButton(corner(), "Hold to talk")).to.not.equal(undefined);
    });

    it("keeps its button beside it, to close it again", async () => {
      expect(findButton(chat(), "Close chat")).to.equal(undefined);
      const toggle = findButton(element, "Close chat");
      expect(toggle.getAttribute("aria-expanded")).to.equal("true");

      await click(element, "Close chat");

      expect(chat().hidden).to.equal(true);
      expect(chat().inert).to.equal(true);
      expect(
        findButton(element, "Open chat").getAttribute("aria-expanded"),
      ).to.equal("false");
    });

    it("closes as the player's turn starts, and stays if reopened in it", async () => {
      element.game = tableView({ actingSeat: 0 });
      await element.updateComplete;
      expect(chat().hidden).to.equal(true);

      await click(element, "Open chat");
      element.game = tableView({ actingSeat: 0 });
      await element.updateComplete;
      expect(chat().hidden).to.equal(false);
    });

    it("keeps following the log, unless scrolled back to read", async () => {
      const log = chat().querySelector(".table-chat__log");
      const entry = (id) => ({ id, kind: "chat", seat: 1, message: `${id}` });
      element.tableLog = Array.from({ length: 30 }, (_, i) => entry(i + 1));
      await element.updateComplete;
      await chat().updateComplete;
      expect(log.scrollTop + log.clientHeight).to.equal(log.scrollHeight);

      log.scrollTop = 0;
      log.dispatchEvent(new Event("scroll"));
      element.tableLog = [...element.tableLog, entry(31)];
      await element.updateComplete;
      await chat().updateComplete;
      expect(log.scrollTop).to.equal(0);
    });
  });

  it("stays at the end of the log as its text rewraps", async () => {
    // A hidden page skips rendering updates, which report resizes.
    const originalResizeObserver = window.ResizeObserver;
    let resized;
    window.ResizeObserver = class {
      constructor(callback) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    };
    try {
      await renderTable();
      element.tableLog = Array.from({ length: 30 }, (_, i) => ({
        id: i + 1,
        kind: "chat",
        seat: 1,
        message: "a line long enough to wrap once the panel narrows",
      }));
      await click(element, "Open chat");
      const log = chat().querySelector(".table-chat__log");
      chat().style.width = "200px";
      expect(log.scrollTop + log.clientHeight).to.be.below(log.scrollHeight);

      resized();

      expect(log.scrollTop + log.clientHeight).to.equal(log.scrollHeight);
    } finally {
      window.ResizeObserver = originalResizeObserver;
    }
  });

  it("leaves decisions to the action panel, without chat or emote buttons", async () => {
    await renderTable();
    const actionPanel = element.querySelector("phg-action-panel");
    await actionPanel.updateComplete;

    expect(findButton(actionPanel, "Emote")).to.equal(undefined);
    expect(actionPanel.textContent).to.include("Waiting for your turn...");
  });

  it("lets a spectator read but not talk", async () => {
    await renderTable({ seated: false });
    await click(element, "Open chat");

    expect(chat().querySelectorAll("li")).to.have.length(2);
    expect(input()).to.equal(null);
    expect(findButton(element, "Hold to talk")).to.equal(undefined);
  });

  describe("holding the mic", () => {
    let microphone;

    afterEach(() => {
      microphone.restore();
    });

    it("records while the mic is held, up to a clip the server takes, and sends it", async () => {
      microphone = installFakeMicrophone();
      await renderTable();
      const mic = findButton(corner(), "Hold to talk");
      const fire = async (type) => {
        mic.dispatchEvent(new PointerEvent(type));
        await corner().updateComplete;
      };

      const menu = new Event("contextmenu", { cancelable: true });
      mic.dispatchEvent(menu);
      expect(menu.defaultPrevented, "a long press calls up no menu").to.equal(
        true,
      );

      const ownSeat = element.querySelector("phg-seat.current-player");
      const talking = () => ownSeat.querySelector('[aria-label="Talking"]');
      await fire("pointerdown");
      await waitUntil(() => microphone.open);
      await waitUntil(talking, "the speaker's seat shows them talking");
      const pressed = mic.getAttribute("aria-pressed");
      const clip = oneEvent(element, "game-action");
      await fire("pointerup");
      const sent = [...new Uint8Array((await clip).detail)];
      await fire("pointerleave");
      await ownSeat.updateComplete;
      expect(talking(), "until they let go").to.not.exist;

      const released = mic.getAttribute("aria-pressed");
      expect([pressed, sent, released, microphone.open]).to.deep.equal([
        "true",
        [9, 9],
        "false",
        false,
      ]);
      expect(microphone.asked, "a voice cleaned up").to.deep.equal({
        audio: {
          noiseSuppression: true,
          autoGainControl: true,
          echoCancellation: true,
        },
      });

      await fire("pointerdown");
      await waitUntil(() => microphone.open);
      const longClip = oneEvent(element, "game-action");
      while (microphone.recorders[1].state === "recording") {
        microphone.say(8 * 1024);
      }
      const { byteLength } = (await longClip).detail;
      expect(byteLength).to.be.below(MAX_VOICE_CLIP_BYTES);
    });

    it("records while Space is held on the mic, however often it repeats", async () => {
      microphone = installFakeMicrophone();
      await renderTable();
      const mic = findButton(corner(), "Hold to talk");
      const key = (type, key, repeat = false) =>
        mic.dispatchEvent(new KeyboardEvent(type, { key, repeat }));

      key("keydown", "a");
      key("keydown", " ");
      key("keydown", " ", true);
      await waitUntil(() => microphone.open);
      const clip = oneEvent(element, "game-action");
      key("keyup", " ");

      expect([...new Uint8Array((await clip).detail)]).to.deep.equal([9, 9]);
      expect(microphone.recorders).to.have.length(1);
    });

    it("ends the clip as the chat docks, which moves the mic", async () => {
      microphone = installFakeMicrophone();
      await renderTable();
      findButton(corner(), "Hold to talk").dispatchEvent(
        new PointerEvent("pointerdown"),
      );
      await waitUntil(() => microphone.open);
      const clip = oneEvent(element, "game-action");

      layout.matches = true;
      layout.dispatchEvent(
        new MediaQueryListEvent("change", { matches: true }),
      );

      expect([...new Uint8Array((await clip).detail)]).to.deep.equal([9, 9]);
      expect(microphone.open).to.equal(false);
    });

    it("sends nothing when let go before the microphone opens", async () => {
      microphone = installFakeMicrophone();
      await renderTable();
      const mic = findButton(corner(), "Hold to talk");
      mic.dispatchEvent(new PointerEvent("pointerdown"));
      mic.dispatchEvent(new PointerEvent("pointerup"));
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect([sent, microphone.recorders, microphone.open]).to.deep.equal([
        [],
        [],
        false,
      ]);
    });

    it("asks for the microphone when the player has denied it", async () => {
      microphone = installFakeMicrophone({ refuse: true });
      await renderTable();
      const toast = oneEvent(element, "toast");
      const mic = findButton(corner(), "Hold to talk");
      mic.dispatchEvent(new PointerEvent("pointerdown"));
      mic.dispatchEvent(new PointerEvent("pointerup"));

      expect((await toast).detail.message).to.equal(
        "Allow the microphone to talk",
      );
    });
  });

  describe("docked beside the actions", () => {
    it("is open by default, and docks open as the window widens", async () => {
      await renderTable();
      expect(chat().hidden).to.equal(true);

      layout.matches = true;
      layout.dispatchEvent(
        new MediaQueryListEvent("change", { matches: true }),
      );
      await element.updateComplete;

      expect(chat().hidden).to.equal(false);
    });

    it("stays open on the player's turn, as it covers nothing", async () => {
      layout.matches = true;
      await renderTable();

      element.game = tableView({ actingSeat: 0 });
      await element.updateComplete;

      expect(chat().hidden).to.equal(false);
    });

    it("keeps the emote and mic in it, beside the message", async () => {
      layout.matches = true;
      await renderTable();

      expect(corner()).to.equal(null);
      expect(findButton(chat(), "Emote")).to.not.equal(undefined);
      expect(findButton(chat(), "Hold to talk")).to.not.equal(undefined);
    });

    it("stays as the player last left it", async () => {
      layout.matches = true;
      await renderTable();
      await click(element, "Close chat");

      await renderTable();
      expect(chat().hidden).to.equal(true);
      await click(element, "Open chat");

      await renderTable();
      expect(chat().hidden).to.equal(false);
    });
  });
});
