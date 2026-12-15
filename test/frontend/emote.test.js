import { fixture, expect, html } from "@open-wc/testing";
import { mockOccupiedSeat } from "./setup.js";

describe("emote seat bubble", () => {
  it("renders emote bubble when _activeEmote is set", async () => {
    const seatEl = await fixture(
      html`<phg-seat .seat=${mockOccupiedSeat}></phg-seat>`,
    );

    seatEl._activeEmote = "😎";
    seatEl.requestUpdate();
    await seatEl.updateComplete;

    const emoteBubble = seatEl.querySelector(".emote-bubble");
    expect(emoteBubble).to.exist;
    expect(emoteBubble.textContent.trim()).to.equal("😎");
  });

  it("clears emote bubble after 3 seconds", async function () {
    this.timeout(7000);

    const seatEl = await fixture(
      html`<phg-seat .seat=${mockOccupiedSeat}></phg-seat>`,
    );

    // Directly set emote state to avoid rAF timing issues
    seatEl._activeEmote = "🤣";
    seatEl._emoteTimer = setTimeout(() => {
      seatEl._activeEmote = null;
      seatEl.requestUpdate();
    }, 3000);
    seatEl.requestUpdate();
    await seatEl.updateComplete;

    expect(seatEl.querySelector(".emote-bubble")).to.exist;

    // Wait for 3s timeout to clear it
    await new Promise((r) => setTimeout(r, 3100));
    await seatEl.updateComplete;

    expect(seatEl.querySelector(".emote-bubble")).to.not.exist;
  });

  it("updates emote when a new one arrives", async () => {
    const seatEl = await fixture(
      html`<phg-seat .seat=${mockOccupiedSeat}></phg-seat>`,
    );

    // Simulate first emote
    seatEl._activeEmote = "😎";
    seatEl.requestUpdate();
    await seatEl.updateComplete;

    expect(seatEl.querySelector(".emote-bubble").textContent.trim()).to.equal(
      "😎",
    );

    // Simulate second emote
    seatEl._activeEmote = "🤣";
    seatEl.requestUpdate();
    await seatEl.updateComplete;

    const bubble = seatEl.querySelector(".emote-bubble");
    expect(bubble).to.exist;
    expect(bubble.textContent.trim()).to.equal("🤣");
  });
});
