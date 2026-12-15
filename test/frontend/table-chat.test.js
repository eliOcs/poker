import { fixture, expect, html } from "@open-wc/testing";
import "../../src/frontend/table-chat.js";

const PLAY = [
  { id: 1, kind: "hand", handNumber: 12 },
  { id: 2, kind: "action", seat: 0, name: "Alice", action: "fold" },
  {
    id: 3,
    kind: "action",
    seat: 1,
    name: undefined,
    action: "raise",
    amount: 400,
    allIn: false,
  },
  {
    id: 4,
    kind: "action",
    seat: 2,
    name: "Bob",
    action: "call",
    amount: 1250,
    allIn: true,
  },
];

describe("phg-table-chat", () => {
  /** @param {number | undefined} displayBigBlind */
  async function lines(displayBigBlind) {
    const chat = await fixture(
      html`<phg-table-chat
        .entries=${PLAY}
        .displayBigBlind=${displayBigBlind}
      ></phg-table-chat>`,
    );
    return [...chat.querySelectorAll("li")].map((li) =>
      li.textContent.replace(/\s+/g, " ").trim(),
    );
  }

  it("marks where each hand starts and says what each player did", async () => {
    expect(await lines(undefined)).to.deep.equal([
      "Hand #12",
      "Alice: folds",
      "Seat 2: raises to $4",
      "Bob: calls $12.50, all-in",
    ]);
  });

  it("gives amounts in big blinds when the player counts in them", async () => {
    expect((await lines(50)).slice(2)).to.deep.equal([
      "Seat 2: raises to 8 BB",
      "Bob: calls 25 BB, all-in",
    ]);
  });
});
