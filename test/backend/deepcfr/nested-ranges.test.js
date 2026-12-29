import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseCard } from "../../../src/backend/deepcfr/cards.js";
import * as flops from "../../../src/backend/deepcfr/flop-search.js";
import * as engine from "../../../src/backend/deepcfr/model.js";
import { estimateHuPreflopLeafRanges } from "../../../src/backend/deepcfr/preflop-search.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import { projectStreetLeafRanges } from "../../../src/backend/deepcfr/river-ranges.js";
import * as river from "../../../src/backend/deepcfr/river-search.js";
import { computeHuCompletedStreetInfo } from "../../../src/backend/deepcfr/river-tree.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";
import * as turn from "../../../src/backend/deepcfr/turn-search.js";
import { assumedPreflopRanges, writeSyntheticDcp } from "./fixtures.js";

const C = { type: "call" };
const to = (/** @type {number} */ cents) => ({ type: "raise", to: cents });
const PREFLOP = [to(250), C];
const FLOP_BET = [...PREFLOP, C, to(333), to(1111), C];

/** @param {string} board @param {unknown[]} actions @param {number[]} [stacks] @param {string} [hole] */
function deal(board, actions, stacks = [20000, 15000], hole = "As Ad") {
  const cards = { hole: hole.split(" "), board: board.split(" ") };
  const seats = [...stacks, 0, 0, 0, 0].slice(0, 6);
  const request = { id: 1, button: 0, seat: 1, stacks: seats, actions };
  const { state } = reconstructStateFromRequest({ ...request, ...cards });
  const pf = estimateHuPreflopLeafRanges(state);
  const flop = flops.estimateHuFlopLeafRanges(state, pf);
  const legal = computeLegalActions(state);
  return { request: { ...request, ...cards }, state, legal, pf, flop };
}
const TURN = deal("Kh 9s 4d 2c", FLOP_BET);
const RIVER = deal("Kh 9s 4d 2c 7h", [...FLOP_BET, to(777), C]);
const TURN_LEAF = turn.estimateHuTurnLeafRanges(RIVER.state, RIVER.flop);

const NINES = [parseCard("9c"), parseCard("9d")];
/** @param {typeof TURN_LEAF} leaf */
const setShare = (leaf) =>
  leaf?.ranges[0].find(
    (_, i) => leaf.combos.c0[i] === NINES[0] && leaf.combos.c1[i] === NINES[1],
  ) ?? 0;

describe("bot engine nested heads-up ranges", () => {
  it("recovers the pot and stacks that started each completed street", () => {
    for (const [street, pot0, stacks0] of /** @type {const} */ ([
      [1, 500, [14750, 19750]],
      [2, 2722, [13639, 18639]],
    ])) {
      const info = computeHuCompletedStreetInfo(RIVER.state, street);
      assert.deepEqual(info, { street, seats: [1, 0], pot0, stacks0 });
    }
  });

  it("weights ranges by the solved flop and turn strategies", () => {
    const checked = deal("Kh 9s 4d 2c", [...PREFLOP, C, C]).flop;
    const [raisedShare, checkedShare] = [RIVER.flop, checked].map(setShare);
    assert.ok(raisedShare && checkedShare && raisedShare > 2 * checkedShare);
    assert.equal(RIVER.flop?.combos.count, 1176);
    assert.equal(TURN_LEAF?.combos.count, 1128);
    for (const range of [...RIVER.flop.ranges, ...TURN_LEAF.ranges]) {
      assert.ok(range.every((w) => Number.isFinite(w) && w > 0));
      assert.ok(Math.abs(range.reduce((a, b) => a + b) - 1) < 1e-4);
    }
  });

  it("answers heads-up turns and rivers from the nested ranges", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-nested-"));
    t.after(() => fs.rmSync(dir, { recursive: true }));
    writeSyntheticDcp(path.join(dir, "m.dcp"));
    const model = engine.loadPolicyModel(path.join(dir, "m.dcp"));
    /** @param {typeof RIVER} spot @param {typeof turn.refineTurnProbs} refine @param {typeof TURN_LEAF} leaf */
    const check = ({ request, state, legal, pf }, refine, leaf) => {
      const { strategy } = engine.decideRequest(model, request);
      const played = strategy.find(({ type }) => type === "call")?.p ?? 0;
      const nested = refine(state, legal, pf, leaf)?.probs[1] ?? 0;
      const heuristic = refine(state, legal, pf)?.probs[1] ?? 0;
      assert.ok(Math.abs(played - nested) < 1e-3);
      assert.ok(Math.abs(heuristic - nested) > 0.01);
    };
    check(TURN, turn.refineTurnProbs, TURN.flop);
    const riverMix = deal(
      "Kh 9s 4d 2c 7h",
      [...FLOP_BET, to(777), C],
      [20000, 15000],
      "Jh Th",
    );
    check(riverMix, river.refineRiverProbs, TURN_LEAF);
  });

  it("reuses solves for any hole cards until 32 newer streets evict them", () => {
    const checked = [...PREFLOP, C, C];
    const solve = (/** @type {string} */ card, hole = "As Ad") =>
      deal(`Kh 9s ${card} 2c`, checked, [300, 300], hole).flop;
    const first = solve("4d");
    assert.equal(solve("4d", "Qs Jd"), first);
    for (const rank of "35678TJQ")
      for (const suit of "cdhs") solve(rank + suit);
    const again = solve("4d");
    assert.notEqual(again, first);
    assert.deepEqual(again, first);
  });

  it("solves a street again for other ranges at its start", () => {
    const { state, pf } = TURN;
    assert.ok(pf);
    const [first, second] = pf;
    const swapped = flops.estimateHuFlopLeafRanges(state, [second, first]);
    assert.notDeepEqual(swapped, TURN.flop);
  });

  it("leaves other streets and rivers with more players to their own search", () => {
    const folds = Array(3).fill({ type: "fold" });
    const actions = [...folds, to(250), ...Array(8).fill(C)];
    const spot = deal("Kh 9s 4d 2c 7h", actions, Array(6).fill(10000));
    const { state: threeWay, legal } = spot;
    const ranges = assumedPreflopRanges(threeWay, [1, 2, 0]);
    for (const state of [threeWay, deal("Kh 9s 4d", PREFLOP).state]) {
      assert.equal(flops.estimateHuFlopLeafRanges(state, ranges), undefined);
      assert.equal(turn.estimateHuTurnLeafRanges(state, RIVER.flop), undefined);
    }
    const fourCall = [...folds.slice(1), to(250), ...Array(11).fill(C)];
    const four = deal("Kh 9s 4d 2c 7h", fourCall, Array(6).fill(10000));
    const refused = [
      flops.refineFlopProbs(TURN.state, TURN.legal, ranges),
      turn.refineTurnProbs(RIVER.state, RIVER.legal, ranges),
      river.refineRiverProbs(four.state, four.legal, ranges),
    ];
    assert.deepEqual(refused, Array(3).fill(undefined));
    const kept = river.refineRiverProbs(threeWay, legal, ranges, TURN_LEAF);
    assert.deepEqual(kept, river.refineRiverProbs(threeWay, legal, ranges));
  });

  it("falls back to regrets, then uniform play, and to a uniform range when no combo survives", () => {
    const ones = Float32Array.of(1, 1, 1);
    /** @type {import("../../../src/backend/deepcfr/river-tree.js").FoldNode} */
    const fold = { kind: "fold", arity: 2, winner: 1, contribs: [0, 0] };
    /** @type {import("../../../src/backend/deepcfr/river-tree.js").DecisionNode} */
    const node = {
      ...{ kind: "decision", player: 0, isTarget: false },
      children: [fold, fold],
      stratSum: Float32Array.of(1, 0, 0, 3, 0, 0),
      regrets: Float32Array.of(0, 3, 0, 0, 1, 0),
    };
    const steps = [{ node, matchIdx: 1 }];
    const raw = Float32Array.from([0.75, 0.25, 0.5], (p) =>
      river.temperedActionWeight(p, 2),
    );
    const sum = raw.reduce((a, b) => a + b, 0);
    assert.deepEqual(river.extractStreetLeafRanges(3, [ones, ones], steps), [
      Float32Array.from(raw, (w) => w / sum),
      Float32Array.of(1 / 3, 1 / 3, 1 / 3),
    ]);
    assert.ok(
      river.temperedActionWeight(0, 4) > 0.1 * river.temperedActionWeight(1, 4),
    );

    const c0 = /** @type {const} */ ([0, 0, 0]);
    const prev = { count: 3, c0, c1: /** @type {const} */ ([1, 2, 3]) };
    const next = { ...prev, count: 2 };
    const [dead, live] = [Float32Array.of(0, 0, 1), Float32Array.of(1, 3, 9)];
    const projected = projectStreetLeafRanges(prev, [dead, live], next);
    assert.deepEqual(projected[0], Float32Array.of(0.5, 0.5));
    assert.deepEqual(projected[1], Float32Array.of(0.25, 0.75));
  });
});
