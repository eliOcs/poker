import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { atF32, atU8 } from "../../../src/backend/deepcfr/at.js";
import { parseCard } from "../../../src/backend/deepcfr/cards.js";
import { estimatePreflopRanges } from "../../../src/backend/deepcfr/preflop-ranges.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import { PF_CLASS } from "../../../src/backend/deepcfr/river-range-features.js";

const [SMALL_BLIND, BIG_BLIND, UTG] = /** @type {const} */ ([1, 2, 3]);
const SEATS = /** @type {const} */ ([BIG_BLIND, UTG]);
const FOLD = { type: "fold" };
const CALL = { type: "call" };
const raise = (/** @type {number} */ to) => ({ type: "raise", to });
const FOLDS = [FOLD, FOLD, FOLD, FOLD];
const OPEN_AND_CALL = [raise(250), ...FOLDS, CALL];
const CALLED_THREE_BET = [
  raise(250),
  ...[FOLD, FOLD, FOLD],
  raise(1100),
  ...[FOLD, CALL],
];

/** @param {unknown[]} actions @param {object} [table] */
function flopRequest(actions, table = {}) {
  const board = ["2c", "8d", "Jh"];
  const stacks = Array.from({ length: 6 }, () => 10000);
  const hand = { id: 1, button: 0, stacks, hole: ["Qc", "Qd"], board, actions };
  return { ...hand, seat: BIG_BLIND, ...table };
}

/** @param {typeof BIG_BLIND | typeof UTG} viewer @param {unknown[]} actions @param {object} [table] @param {import("../../../src/backend/deepcfr/river-ranges.js").EntrySeats} [seats] */
function rangesSeenBy(viewer, actions, table, seats = SEATS) {
  const request = flopRequest(actions, table);
  const { state, pressure } = reconstructStateFromRequest(request);
  return estimatePreflopRanges(state, seats, viewer, pressure);
}

/** @param {ReturnType<typeof rangesSeenBy>} ranges @param {typeof BIG_BLIND | typeof UTG} seat @param {string} hand */
function weight([bigBlind, utg], seat, hand) {
  const [a, b] = [hand.slice(0, 2), hand.slice(2)].map(parseCard);
  const cls = atU8(PF_CLASS, (a ?? 0) * 52 + (b ?? 0));
  return atF32(seat === UTG ? utg : bigBlind, cls);
}

describe("bot engine preflop ranges", () => {
  it("knows that a player who only called a 3-bet rarely holds aces", () => {
    const table = { seat: SMALL_BLIND };
    const seats = /** @type {const} */ ([SMALL_BLIND, UTG]);
    const ranges = rangesSeenBy(UTG, CALLED_THREE_BET, table, seats);

    assert.ok(weight(ranges, UTG, "QsQh") > 3 * weight(ranges, UTG, "AsAh"));
    assert.ok(weight(ranges, UTG, "QsQh") > 50 * weight(ranges, UTG, "7c2d"));
  });

  it("allows opponents hands that its own blueprint would not play", () => {
    const own = rangesSeenBy(UTG, OPEN_AND_CALL);
    const seen = rangesSeenBy(BIG_BLIND, OPEN_AND_CALL);

    assert.ok(weight(seen, UTG, "7c2d") > 3 * weight(own, UTG, "7c2d"));
    assert.ok(weight(own, UTG, "AsAh") > weight(seen, UTG, "AsAh"));
  });

  it("learns less from a limp than from a raise", () => {
    const suitedAceOverTrash = (/** @type {unknown} */ first) => {
      const ranges = rangesSeenBy(UTG, [first, ...FOLDS, CALL]);
      return weight(ranges, UTG, "AsQs") / weight(ranges, UTG, "7c2d");
    };

    assert.equal(suitedAceOverTrash(CALL), 1);
    assert.ok(suitedAceOverTrash(raise(250)) > 10);
  });

  it("expects other hands when chips are worth prize money", () => {
    const tournament = { prizes: [50, 50 - 1e-9, 1], others: [200, 200] };
    const stacks = Array.from({ length: 6 }, () => 2000);
    const cash = rangesSeenBy(UTG, OPEN_AND_CALL, { stacks });
    const bubble = rangesSeenBy(UTG, OPEN_AND_CALL, { stacks, tournament });

    assert.notDeepEqual(bubble, cash);
  });
});
