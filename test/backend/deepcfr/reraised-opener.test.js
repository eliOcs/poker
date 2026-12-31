import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { atF32, atU8 } from "../../../src/backend/deepcfr/at.js";
import { parseCard } from "../../../src/backend/deepcfr/cards.js";
import {
  CLASS_HANDS,
  RANGE_NET,
} from "../../../src/backend/deepcfr/preflop-range-net.js";
import { estimatePreflopRanges } from "../../../src/backend/deepcfr/preflop-ranges.js";
import { decideRequest } from "../../../src/backend/deepcfr/model.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  refineReraisedOpener,
  solveReraisedOpener,
} from "../../../src/backend/deepcfr/reraised-opener.js";
import { PF_CLASS } from "../../../src/backend/deepcfr/river-range-features.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";

const [SMALL_BLIND, BIG_BLIND, UTG] = /** @type {const} */ ([1, 2, 3]);
const FOLD = { type: "fold" };
const CALL = { type: "call" };
const raise = (/** @type {number} */ to) => ({ type: "raise", to });
const FOLDS = [FOLD, FOLD, FOLD, FOLD];
const OPEN = raise(250);
const [FOLD_ID, CALL_ID] = [0, 1];

/** @param {unknown[]} actions @param {object} [table] */
function request(actions, table) {
  const stacks = Array.from({ length: 6 }, () => 10000);
  const hand = { id: 1, button: 0, stacks, hole: ["As", "Ad"], board: [] };
  return { ...hand, seat: UTG, actions, ...table };
}

/** @param {unknown[]} actions @param {object} [table] */
function answer(actions, table) {
  const { state, pressure } = reconstructStateFromRequest(
    request(actions, table),
  );
  return refineReraisedOpener(state, computeLegalActions(state), pressure);
}

/** How often an UTG opener folds the hands that it opens. @param {number} to */
function foldsTo(to) {
  const { state, pressure } = reconstructStateFromRequest(
    request([OPEN, ...FOLDS, raise(to)]),
  );
  const play = solveReraisedOpener(state, computeLegalActions(state), pressure);
  const opened = reconstructStateFromRequest(
    request([OPEN, ...FOLDS, CALL], {
      board: ["2c", "8d", "Jh"],
      seat: BIG_BLIND,
    }),
  );
  const [, opens] = estimatePreflopRanges(
    opened.state,
    [BIG_BLIND, UTG],
    UTG,
    pressure,
  );
  const totals = { folded: 0, all: 0 };
  for (let cls = 0; cls < CLASS_HANDS.count; cls += 1) {
    const weight = atF32(opens, cls) * atF32(CLASS_HANDS.combos, cls);
    const probs = play?.(cls);
    assert.ok(probs);
    totals.all += weight;
    totals.folded += weight * atF32(probs, FOLD_ID);
  }
  return totals.folded / totals.all;
}

describe("opener facing the big blind's re-raise", () => {
  it("folds more to bigger re-raises, but too seldom for a bluff to win", () => {
    const sizes = [750, 1050, 1625];
    const folds = sizes.map(foldsTo);

    assert.deepEqual(
      folds,
      folds.toSorted((a, b) => a - b),
    );
    for (const [i, to] of sizes.entries()) {
      const risked = to - 100;
      assert.ok(
        (folds[i] ?? 1) < risked / (risked + 400),
        `${to}: ${folds[i]}`,
      );
    }
  });

  it("answers for the button when the big blind raises a second time", () => {
    const opens = [FOLD, FOLD, FOLD, OPEN, FOLD];
    const line = [...opens, raise(1050), raise(2520), raise(10000)];
    const button = { seat: 0 };

    assert.ok(atF32(answer(line, button) ?? [], CALL_ID) > 0.99);
    const trash = answer(line, { ...button, hole: ["7c", "2d"] });
    assert.ok(atF32(trash ?? [], FOLD_ID) > 0.99);
  });

  it("calls a short stack's all-in with hands that would fold to a big one", () => {
    const stacks = [10000, 10000, 1000, 10000, 10000, 10000];
    const hole = ["As", "9s"];

    const short = answer([OPEN, ...FOLDS, raise(1000)], { stacks, hole });
    const deep = answer([OPEN, ...FOLDS, raise(10000)], { hole });

    assert.ok(atF32(short ?? [], CALL_ID) > 0.9);
    assert.ok(atF32(deep ?? [], FOLD_ID) > 0.9);
  });

  it("leaves other spots to the blueprint", () => {
    const [call, tail] = [
      [OPEN, CALL],
      [FOLD, FOLD, FOLD, raise(1100)],
    ];
    const callerGaveUp = [
      ...[OPEN, CALL, FOLD, FOLD, FOLD, raise(1100)],
      ...[raise(2640), FOLD, raise(10000)],
    ];
    const bySmallBlind = [OPEN, FOLD, FOLD, FOLD, raise(1100), FOLD];
    const smallBlindOpens = [...FOLDS, OPEN, raise(750)];
    const limped = [CALL, ...FOLDS, raise(450)];
    const prizes = { prizes: [50, 30, 20], others: [200, 200] };

    assert.equal(answer([...call, ...tail]), undefined);
    assert.equal(answer(callerGaveUp), undefined);
    assert.equal(answer(bySmallBlind), undefined);
    assert.equal(answer(smallBlindOpens, { seat: SMALL_BLIND }), undefined);
    assert.equal(answer(limped), undefined);
    assert.equal(answer([]), undefined);
    assert.equal(answer([OPEN, ...FOLDS], { seat: BIG_BLIND }), undefined);
    assert.equal(
      answer([OPEN, ...FOLDS, raise(1100)], { tournament: prizes }),
      undefined,
    );
  });

  it("is what the engine plays, and what it later believes that it held", () => {
    const line = [OPEN, ...FOLDS, raise(1050)];
    const decision = decideRequest(RANGE_NET, request(line));
    const probs = answer(line, { hole: ["7c", "2d"] });
    const { state, pressure } = reconstructStateFromRequest(
      request([...line, CALL], {
        board: ["2c", "8d", "Jh"],
        seat: BIG_BLIND,
      }),
    );
    const seats = /** @type {const} */ ([BIG_BLIND, UTG]);
    const [, own] = estimatePreflopRanges(state, seats, UTG, pressure);
    const weight = (/** @type {string} */ a, /** @type {string} */ b) =>
      atF32(own, atU8(PF_CLASS, parseCard(a) * 52 + parseCard(b)));

    assert.equal(decision.source, "search");
    assert.ok(probs && atF32(probs, FOLD_ID) > 0.99);
    assert.ok(weight("Js", "Jd") > 100 * weight("7c", "2d"));
  });

  it("still searches the flop after more raises than the engine itself makes", () => {
    const war = [400, 550, 700, 850].map(raise);
    const flop = { board: ["2c", "8d", "Jh"], seat: BIG_BLIND };

    const decision = decideRequest(
      RANGE_NET,
      request([OPEN, ...FOLDS, ...war, CALL], flop),
    );

    assert.equal(decision.source, "search");
  });
});
