import { fixture, expect, html, waitUntil } from "@open-wc/testing";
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

describe("phg-game table talk bubbles", () => {
  let element;

  beforeEach(async () => {
    element = await fixture(html`<phg-game game-id="test123"></phg-game>`);
    element.game = createSocialGame();
    await element.updateComplete;
    await element.querySelector("phg-action-panel").updateComplete;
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

    it("shows a talking player on their seat", async () => {
      element.socialAction = {
        type: "social",
        action: "voice",
        seat: 1,
        delay: 0,
        duration: 1,
      };
      const seat = element.querySelector('phg-seat[data-seat="1"]');

      await waitUntil(() => seat.querySelector('[aria-label="Talking"]'));
    });
  });
});
