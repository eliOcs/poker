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
  { id: 5, kind: "board", street: "turn", cards: ["Jh", "Td", "5c", "2s"] },
  {
    id: 6,
    kind: "win",
    seat: 2,
    name: "Bob",
    amount: 2650,
    hand: "Pair of Jacks",
    pot: { index: 2, count: 3 },
  },
  {
    id: 20,
    kind: "win",
    seat: 0,
    name: "Alice",
    amount: 4000,
    hand: "Two Pair, Jacks and Fives",
    pot: { index: 0, count: 3 },
  },
  { id: 7, kind: "win", seat: 0, name: "Alice", amount: 150, hand: undefined },
  { id: 8, kind: "seat", seat: 3, name: "Cy", change: "join" },
  { id: 9, kind: "seat", seat: 3, name: "Cy", change: "buyIn", amount: 5000 },
  { id: 10, kind: "seat", seat: 0, name: "Alice", change: "sitOut" },
  { id: 11, kind: "seat", seat: 0, name: "Alice", change: "sitIn" },
  { id: 12, kind: "seat", seat: 2, name: "Bob", change: "leave" },
  { id: 13, kind: "blinds", level: 3, small: 25, big: 50, ante: 0 },
  { id: 14, kind: "blinds", level: 4, small: 50, big: 100, ante: 10 },
  { id: 15, kind: "place", seat: 3, name: "Cy", place: 3 },
  { id: 16, kind: "place", seat: 0, name: "Alice", place: 1 },
  { id: 17, kind: "move", seat: 1, name: "Dee", tableName: "Table 2" },
  { id: 18, kind: "show", seat: 2, name: "Bob", cards: ["As", "Kh"] },
  { id: 19, kind: "voice", seat: 0, name: "Alice" },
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
    // What a screen reader says: the suits it hears, not their drawings.
    return [...chat.querySelectorAll("li")].map((li) => {
      const line = /** @type {Element} */ (li.cloneNode(true));
      for (const hidden of line.querySelectorAll('[aria-hidden="true"]')) {
        hidden.remove();
      }
      return line.textContent.replace(/\s+/g, " ").trim();
    });
  }

  it("marks where each hand starts and says what each player did and won, who came and went, and who talked", async () => {
    expect(await lines(undefined)).to.deep.equal([
      "Hand #12",
      "Alice: folds",
      "Seat 2: raises to $4",
      "Bob: calls $12.50, all-in",
      "Turn: J♥ 10♦ 5♣ 2♠",
      "Bob: wins $26.50 from side pot 2 with Pair of Jacks",
      "Alice: wins $40 from the main pot with Two Pair, Jacks and Fives",
      "Alice: wins $1.50",
      "Cy: joins the table",
      "Cy: buys in for $50",
      "Alice: sits out",
      "Alice: sits back in",
      "Bob: leaves the table",
      "Level 3: blinds $0.25/$0.50",
      "Level 4: blinds $0.50/$1, ante $0.10",
      "Cy: finishes 3rd",
      "Alice: wins the tournament",
      "Dee: moves to Table 2",
      "Bob: shows A♠ K♥",
      "Alice: talks",
    ]);
  });

  it("gives amounts in big blinds when the player counts in them", async () => {
    expect((await lines(50)).slice(2, -1)).to.deep.equal([
      "Seat 2: raises to 8 BB",
      "Bob: calls 25 BB, all-in",
      "Turn: J♥ 10♦ 5♣ 2♠",
      "Bob: wins 53 BB from side pot 2 with Pair of Jacks",
      "Alice: wins 80 BB from the main pot with Two Pair, Jacks and Fives",
      "Alice: wins 3 BB",
      "Cy: joins the table",
      "Cy: buys in for 100 BB",
      "Alice: sits out",
      "Alice: sits back in",
      "Bob: leaves the table",
      "Level 3: blinds $0.25/$0.50",
      "Level 4: blinds $0.50/$1, ante $0.10",
      "Cy: finishes 3rd",
      "Alice: wins the tournament",
      "Dee: moves to Table 2",
      "Bob: shows A♠ K♥",
    ]);
  });
});
