import { aTimeout, fixture, expect, html, waitUntil } from "@open-wc/testing";
import "./setup.js";
const TICK_MS = 100;
const ARMING_MS = 40;

const RAISE = { action: "raise", min: 400, max: 5000, step: 25 };
const SOCIAL = [{ action: "emote" }, { action: "chat" }];

/** @param {Element} panel @param {RegExp} label */
function button(panel, label) {
  const match = [...panel.querySelectorAll("button")].find((candidate) =>
    label.test(candidate.textContent.replace(/\s+/g, " ").trim()),
  );
  if (!match) throw new Error(`No button matches ${label}`);
  return match;
}

/** @param {Element} panel */
function bettingSlots(panel) {
  const rows = panel.querySelectorAll(".betting-row");
  expect(rows).to.have.length(1);
  return [...rows[0].children].map((slot) =>
    slot.textContent.replace(/\s+/g, " ").trim(),
  );
}

async function renderPanel(actions, props = {}) {
  const panel = await fixture(
    html`<phg-action-panel
      .actions=${actions}
      .seatIndex=${0}
      .seatedCount=${2}
      .bigBlind=${200}
      .smallBlind=${100}
      .currentBet=${200}
      .tickMs=${TICK_MS}
    ></phg-action-panel>`,
  );
  Object.assign(panel, props);
  await panel.updateComplete;
  const sent = [];
  panel.addEventListener("game-action", (event) => sent.push(event.detail));
  return { panel, sent };
}

/** @param {Element} panel @param {object[]} actions */
async function serverSends(panel, actions, props = {}) {
  Object.assign(panel, { actions, ...props });
  await panel.updateComplete;
}

describe("action panel slots", () => {
  it("puts each pre-action in the slot its action takes when the turn opens", async () => {
    const { panel } = await renderPanel([
      { action: "preAction", callAmount: 200 },
    ]);
    expect(bettingSlots(panel)).to.deep.equal(["Fold", "Call $2", ""]);

    await serverSends(panel, [
      { action: "fold" },
      { action: "call", amount: 200 },
      RAISE,
    ]);
    expect(bettingSlots(panel)).to.deep.equal([
      "Fold",
      "Call $2",
      "Raise to $4",
    ]);
  });

  it("leaves the fold slot empty when checking is free", async () => {
    const { panel } = await renderPanel([
      { action: "preAction", callAmount: 0 },
    ]);
    expect(bettingSlots(panel)).to.deep.equal(["Check / Fold", "", ""]);

    await serverSends(panel, [
      { action: "check" },
      { action: "bet", min: 200, max: 5000, step: 25 },
    ]);
    expect(bettingSlots(panel)).to.deep.equal(["", "Check", "Bet $2"]);
  });

  it("keeps the betting row at the bottom, below social and clock buttons", async () => {
    const { panel } = await renderPanel([
      { action: "callClock" },
      { action: "preAction", callAmount: 0 },
      ...SOCIAL,
    ]);
    expect(panel.lastElementChild?.classList.contains("betting-row")).to.equal(
      true,
    );
  });

  it("keeps every slot in place across pre-actions and the turn", async () => {
    const { panel } = await renderPanel([
      { action: "preAction", callAmount: 200 },
    ]);
    const slotRects = () =>
      [...panel.querySelectorAll(".betting-row > *")].map((slot) => {
        const { left, width } = slot.getBoundingClientRect();
        return [left, width];
      });
    const waiting = slotRects();
    await serverSends(panel, [
      { action: "fold" },
      { action: "call", amount: 200 },
      RAISE,
    ]);
    expect(slotRects()).to.deep.equal(waiting);
  });
});

describe("action panel arming", () => {
  it("accepts presses on the buttons it first renders", async () => {
    const { panel, sent } = await renderPanel([
      { action: "fold" },
      { action: "call", amount: 200 },
      RAISE,
    ]);
    button(panel, /^Call/).click();
    expect(sent).to.deep.equal([{ action: "call" }]);
  });

  it("ignores a button for 0.4 of a tick after it appears, then accepts it", async () => {
    const { panel, sent } = await renderPanel([
      { action: "preAction", callAmount: 0 },
    ]);
    await serverSends(panel, [
      { action: "check" },
      { ...RAISE, action: "bet" },
    ]);

    const bet = button(panel, /^Bet/);
    expect(bet.disabled).to.equal(true);
    bet.click();
    expect(sent).to.deep.equal([]);

    const appearedAt = performance.now();
    await waitUntil(() => !bet.disabled);
    const armedAfter = performance.now() - appearedAt;
    expect(armedAfter).to.be.at.least(ARMING_MS - 5);
    expect(armedAfter).to.be.below(TICK_MS * 2);
    bet.click();
    expect(sent).to.have.length(1);
    expect(sent[0].action).to.equal("bet");
  });

  it("keeps a decision armed when the turn opens on the same choice", async () => {
    const { panel, sent } = await renderPanel([
      { action: "preAction", callAmount: 200 },
    ]);
    await serverSends(panel, [
      { action: "fold" },
      { action: "call", amount: 200 },
      RAISE,
    ]);

    expect(button(panel, /^Fold$/).disabled).to.equal(false);
    button(panel, /^Call \$2$/).click();
    expect(sent).to.deep.equal([{ action: "call" }]);
    expect(button(panel, /^Raise/).disabled).to.equal(true);
  });

  it("ignores a call whose amount changed after a raise", async () => {
    const { panel, sent } = await renderPanel([
      { action: "preAction", callAmount: 200 },
    ]);
    await serverSends(panel, [{ action: "preAction", callAmount: 800 }]);

    button(panel, /Call \$8/).click();
    expect(sent).to.deep.equal([]);
  });

  it("ignores a press that began before the button appeared", async () => {
    const { panel, sent } = await renderPanel(SOCIAL);
    button(panel, /^Chat$/).dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    await serverSends(panel, [
      { action: "preAction", callAmount: 0 },
      ...SOCIAL,
    ]);
    await aTimeout(ARMING_MS);

    button(panel, /Check \/ Fold/).dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 1 }),
    );
    expect(sent).to.deep.equal([]);
  });

  it("ignores presses while an action awaits the server, without hiding the buttons", async () => {
    const { panel, sent } = await renderPanel([
      { action: "fold" },
      { action: "call", amount: 200 },
      RAISE,
    ]);
    panel.actionPending = true;
    await panel.updateComplete;

    button(panel, /^Fold$/).click();
    expect(sent).to.deep.equal([]);
    expect(panel.textContent).not.to.include("Waiting for server");
  });
});
