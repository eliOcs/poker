import { fixture, expect, html } from "@open-wc/testing";
import { mockOccupiedSeat } from "./setup.js";
import { createFakeClock } from "./fake-clock.js";

describe("seat social animations and tab visibility", () => {
  let seat;
  let visibility;
  let originalVisibility;
  let originalRequestFrame;
  let originalCancelFrame;
  let frames;

  beforeEach(async () => {
    seat = await fixture(html`<phg-seat .seat=${mockOccupiedSeat}></phg-seat>`);
    visibility = "visible";
    originalVisibility = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    originalRequestFrame = globalThis.requestAnimationFrame;
    originalCancelFrame = globalThis.cancelAnimationFrame;
    frames = new Map();
    let frameId = 0;
    globalThis.requestAnimationFrame = (callback) => {
      frames.set(++frameId, callback);
      return frameId;
    };
    globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  });

  afterEach(() => {
    seat.remove();
    globalThis.requestAnimationFrame = originalRequestFrame;
    globalThis.cancelAnimationFrame = originalCancelFrame;
    if (originalVisibility) {
      Object.defineProperty(document, "visibilityState", originalVisibility);
    } else {
      delete document.visibilityState;
    }
  });

  function setVisibility(value) {
    visibility = value;
    document.dispatchEvent(new Event("visibilitychange"));
  }

  async function renderFrame() {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(performance.now());
    await seat.updateComplete;
  }

  function expectNoBubbles() {
    expect(seat.querySelector(".emote-bubble")).to.not.exist;
    expect(seat.querySelector(".chat-bubble")).to.not.exist;
  }

  it("shows a chat for three seconds", async () => {
    const clock = createFakeClock();
    try {
      seat.showChat("gg");
      await renderFrame();
      clock.advance(2999);
      await seat.updateComplete;
      expect(seat.textContent).to.include("gg");

      clock.advance(1);
      await seat.updateComplete;

      expect(seat.textContent).not.to.include("gg");
    } finally {
      clock.restore();
    }
  });

  it("shows the player talking while their voice clip plays", async () => {
    const clock = createFakeClock();
    const talking = () => seat.querySelector('[aria-label="Talking"]');
    try {
      seat.showTalking(1, 2);
      clock.advance(999);
      await seat.updateComplete;
      expect(talking(), "not before the clip starts").to.not.exist;

      clock.advance(1);
      await seat.updateComplete;
      expect(talking()).to.exist;

      seat.showChat("gg");
      await renderFrame();
      expect(
        [...seat.querySelectorAll(".chat-bubble")].map((bubble) =>
          bubble.textContent.trim(),
        ),
        "the voice keeps the bubble",
      ).to.deep.equal([""]);

      clock.advance(2000);
      await seat.updateComplete;
      expect(talking(), "not once it ends").to.not.exist;
    } finally {
      clock.restore();
    }
  });

  it("discards hidden-tab messages and renders fresh messages after returning", async () => {
    setVisibility("hidden");
    for (let i = 0; i < 10; i++) {
      seat.showEmote("😎");
      seat.showChat("Old message");
    }
    setVisibility("visible");
    await renderFrame();
    expectNoBubbles();

    seat.showEmote("🤣");
    seat.showChat("Fresh message");
    await renderFrame();
    expect(seat.querySelector(".emote-bubble").textContent).to.equal("🤣");
    expect(seat.querySelector(".chat-bubble").textContent).to.equal(
      "Fresh message",
    );
  });

  it("clears active bubbles and cancels pending animations when the tab hides", async () => {
    seat.showEmote("😎");
    seat.showChat("Already visible");
    await renderFrame();
    expect(seat.querySelector(".emote-bubble")).to.exist;
    expect(seat.querySelector(".chat-bubble")).to.exist;

    setVisibility("hidden");
    await seat.updateComplete;
    expectNoBubbles();

    setVisibility("visible");
    seat.showEmote("🤯");
    seat.showChat("Pending frame");
    setVisibility("hidden");
    setVisibility("visible");
    await renderFrame();
    expectNoBubbles();
  });

  it("does not replay pending animations when a seat is removed and reattached", async () => {
    seat.showEmote("😎");
    seat.showChat("Old table");
    const parent = seat.parentElement;
    seat.remove();
    parent.append(seat);
    await renderFrame();
    expectNoBubbles();
  });
});
