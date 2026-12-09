import { fixture, expect, html } from "@open-wc/testing";
import { sendKeys } from "@web/test-runner-commands";
import {
  createMockGameState,
  mockOccupiedSeat,
  mockOpponentSeat,
  mockEmptySeat,
} from "./setup.js";

function createSocialGame() {
  return createMockGameState({
    hand: {
      phase: "preflop",
      collectedPot: 7500,
      currentBet: 5000,
      actingSeat: 1,
    },
    seats: [
      {
        ...mockOccupiedSeat,
        isActing: false,
        actions: [{ action: "emote" }, { action: "chat" }],
      },
      { ...mockOpponentSeat, isActing: true },
      ...[2, 3, 4, 5].map((seat) => ({
        ...mockEmptySeat,
        actions: [{ action: "sit", seat }],
      })),
    ],
  });
}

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

describe("phg-game chat and emotes", () => {
  let element;
  let sent;

  beforeEach(async () => {
    element = await fixture(html`<phg-game game-id="test123"></phg-game>`);
    element.game = createSocialGame();
    sent = [];
    element.addEventListener("game-action", (event) => sent.push(event.detail));
    await element.updateComplete;
    await element.querySelector("phg-action-panel").updateComplete;
  });

  const dialog = (label) =>
    element.querySelector(`phg-modal dialog[aria-label="${label}"]`);

  async function openChat() {
    findButton(element.querySelector("phg-action-panel"), "Chat").click();
    await element.updateComplete;
    return /** @type {HTMLTextAreaElement} */ (
      dialog("Chat").querySelector('textarea[name="message"]')
    );
  }

  async function pressEnter() {
    await sendKeys({ press: "Enter" });
    await element.updateComplete;
  }

  it("sends a trimmed chat message on Enter and closes the chat", async () => {
    const input = await openChat();
    expect(dialog("Chat").open).to.equal(true);
    input.focus();
    await sendKeys({ type: "  nice hand  " });

    await pressEnter();

    expect(sent).to.deep.equal([{ action: "chat", message: "nice hand" }]);
    expect(dialog("Chat")).to.equal(null);
  });

  it("sends with the Send button", async () => {
    const input = await openChat();
    input.value = "gg";

    findButton(dialog("Chat"), "Send").click();
    await element.updateComplete;

    expect(sent).to.deep.equal([{ action: "chat", message: "gg" }]);
  });

  it("keeps a new line on Shift+Enter instead of sending", async () => {
    const input = await openChat();
    input.focus();
    await sendKeys({ type: "first line" });

    await sendKeys({ down: "Shift" });
    await pressEnter();
    await sendKeys({ up: "Shift" });

    expect(input.value).to.equal("first line\n");
    expect(sent).to.deep.equal([]);
    expect(dialog("Chat").open).to.equal(true);
  });

  it("sends nothing for a blank message and keeps the chat open", async () => {
    const input = await openChat();
    input.focus();
    await sendKeys({ type: "   " });

    await pressEnter();

    expect(sent).to.deep.equal([]);
    expect(dialog("Chat").open).to.equal(true);
  });

  it("closes the chat and the emote picker without sending", async () => {
    await openChat();
    findButton(dialog("Chat"), "Close").click();
    await element.updateComplete;
    expect(dialog("Chat")).to.equal(null);

    findButton(element.querySelector("phg-action-panel"), "Emote").click();
    await element.updateComplete;
    findButton(dialog("Emote"), "Close").click();
    await element.updateComplete;

    expect(dialog("Emote")).to.equal(null);
    expect(sent).to.deep.equal([]);
  });

  describe("from other players", () => {
    const originalRequestFrame = globalThis.requestAnimationFrame;
    let frames;

    // Bubbles wait for a frame, and background test pages neither run frames
    // nor report themselves visible.
    beforeEach(() => {
      frames = [];
      globalThis.requestAnimationFrame = (callback) => frames.push(callback);
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
    });

    afterEach(() => {
      globalThis.requestAnimationFrame = originalRequestFrame;
      delete document.visibilityState;
    });

    for (const [socialAction, shown] of [
      [{ action: "chat", seat: 1, message: "well played" }, "well played"],
      [{ action: "emote", seat: 1, emoji: "😎" }, "😎"],
    ]) {
      it(`shows a ${socialAction.action} on the sender's seat`, async () => {
        element.socialAction = socialAction;
        await element.updateComplete;
        for (const frame of frames.splice(0)) frame(performance.now());

        const seat = element.querySelector('phg-seat[data-seat="1"]');
        await seat.updateComplete;
        expect(seat.textContent).to.include(shown);
      });
    }
  });
});
