import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import { renderHandPreviewImage } from "../../src/backend/hand-preview-image.js";
import { countColor, readPixels } from "./preview-pixels.js";

const WINNING_BORDER = "#f4a020";
const CARD_BACK = "#3366cc";
const EMPTY_BOARD_SLOT = "#2d2d44";
const HAND_RANK_ROWS = { top: 390, bottom: 430 };

const SHOWDOWN = {
  tableId: "table1",
  handNumber: 4,
  board: ["Ah", "Kh", "Qh", "5c", "2d"],
  winningCards: ["Ah", "Kh", "Qh", "Jh", "Th"],
  winners: [
    {
      id: "bob",
      name: "Bob",
      won: 1000,
      handRank: "Royal Flush",
      cards: ["Jh", "Th"],
    },
  ],
  shown: [{ name: "Bob", cards: ["Jh", "Th"] }],
};

/**
 * @param {object} hand
 * @param {import("../../src/shared/avatar.js").AvatarConfiguration} [avatar]
 */
async function render(hand, avatar) {
  return readPixels(await renderHandPreviewImage(hand, avatar));
}

describe("hand preview image", () => {
  it("draws the winner's avatar, cards and the board", async () => {
    const pixels = await render(SHOWDOWN, DEFAULT_AVATAR);

    assert.ok(countColor(pixels, DEFAULT_AVATAR.background.color) > 10_000);
    assert.ok(countColor(pixels, WINNING_BORDER) > 0);
    assert.equal(countColor(pixels, CARD_BACK), 0);
    assert.equal(countColor(pixels, EMPTY_BOARD_SLOT), 0);
  });

  it("keeps unshown cards face down and undealt ones empty", async () => {
    const pixels = await render({
      ...SHOWDOWN,
      board: ["9s", "8c", "3d"],
      winningCards: [],
      winners: [{ id: "bob", name: "Bob", won: 75, cards: ["??", "??"] }],
      shown: [],
    });

    assert.ok(countColor(pixels, CARD_BACK) > 0);
    assert.ok(countColor(pixels, EMPTY_BOARD_SLOT) > 0);
    assert.equal(countColor(pixels, WINNING_BORDER), 0);
    assert.ok(countColor(pixels, "#ffffff", HAND_RANK_ROWS) > 0);
  });

  it("names no hand when the winners won with different ones", async () => {
    const [bob] = SHOWDOWN.winners;
    const shared = await render({
      ...SHOWDOWN,
      winners: [bob, { ...bob, id: "alice", name: "Alice" }],
    });
    const different = await render({
      ...SHOWDOWN,
      winners: [bob, { ...bob, id: "alice", name: "Alice", handRank: "Pair" }],
    });

    assert.ok(countColor(shared, "#ffffff", HAND_RANK_ROWS) > 0);
    assert.equal(countColor(different, "#ffffff", HAND_RANK_ROWS), 0);
  });
});
