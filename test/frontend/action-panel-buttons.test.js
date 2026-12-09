import { fixture, expect, html } from "@open-wc/testing";
import "./setup.js";

/**
 * @param {import("../../src/backend/poker/player-view.js").PlayerAction[]} actions
 * @param {Partial<import("../../src/frontend/action-panel.js").ActionPanel>} [props]
 */
async function renderPanel(actions, props = {}) {
  const panel = await fixture(
    html`<phg-action-panel
      .actions=${actions}
      .seatIndex=${0}
      .seatedCount=${2}
      .bigBlind=${200}
      .smallBlind=${100}
      .currentBet=${200}
    ></phg-action-panel>`,
  );
  Object.assign(panel, props);
  await panel.updateComplete;
  const sent = [];
  panel.addEventListener("game-action", (event) => sent.push(event.detail));
  return { panel, sent };
}

/** @param {Element} panel @param {string} label */
const findButton = (panel, label) =>
  [...panel.querySelectorAll("button")].find(
    (button) => button.textContent.replace(/\s+/g, " ").trim() === label,
  );

describe("action panel buttons", () => {
  for (const [state, actions, props, label, message] of [
    [
      "sitting out",
      [{ action: "sitIn", cost: 0 }, { action: "leave" }],
      {},
      "Leave Table",
      { action: "leave" },
    ],
    [
      "busted with a rebuy",
      [{ action: "rebuy" }, { action: "leave" }],
      {},
      "Leave",
      { action: "leave" },
    ],
    [
      "busted with a rebuy",
      [{ action: "rebuy" }, { action: "leave" }],
      {},
      "Rebuy",
      { action: "rebuy" },
    ],
    [
      "waiting on a slow player",
      [{ action: "callClock" }],
      {},
      "Call the clock",
      { action: "callClock" },
    ],
    [
      "able to start",
      [{ action: "start" }],
      {},
      "Start Game",
      { action: "start" },
    ],
    [
      "with a fold queued",
      [{ action: "preAction", callAmount: 200 }],
      { preAction: { type: "checkFold" } },
      "Fold",
      { action: "clearPreAction" },
    ],
    [
      "with a call queued",
      [{ action: "preAction", callAmount: 200 }],
      { preAction: { type: "callAmount", amount: 200 } },
      "Fold",
      { action: "preAction", type: "checkFold" },
    ],
  ]) {
    it(`sends ${message.action} from ${label} when ${state}`, async () => {
      const { panel, sent } = await renderPanel(actions, props);

      findButton(panel, label).click();

      expect(sent).to.deep.equal([message]);
    });
  }

  it("congratulates the tournament winner", async () => {
    const { panel } = await renderPanel([], { isWinner: true });

    expect(panel.textContent.trim()).to.equal("You've won!");
  });
});
