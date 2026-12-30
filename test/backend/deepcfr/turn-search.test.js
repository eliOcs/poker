import { describe, it } from "node:test";
import assert from "node:assert";
import { ALL_CARD_IDS, parseCard } from "../../../src/backend/deepcfr/cards.js";
import { estimateHuPreflopLeafRanges } from "../../../src/backend/deepcfr/preflop-search.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  TURN_COMBOS,
  estimateTurnEntryRanges,
} from "../../../src/backend/deepcfr/river-ranges.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";
import {
  buildTurnCombos,
  estimateHuTurnLeafRanges,
  refineTurnProbs,
} from "../../../src/backend/deepcfr/turn-search.js";
import { buildFlopCombos } from "../../../src/backend/deepcfr/flop-search.js";
import {
  RIVER_CHANCE_DENOM,
  TURN_LIVE_CARDS,
  buildTurnRiverIndex,
  showdownOneRiver,
} from "../../../src/backend/deepcfr/turn-river-index.js";
import { evalTwoWayFold } from "../../../src/backend/deepcfr/river-terminals.js";
import { runSubgameDcfr } from "../../../src/backend/deepcfr/river-search.js";
import { assumedPreflopRanges } from "./fixtures.js";
import { createBucketTree } from "../../../src/backend/deepcfr/bucket-tree.js";
import { SAMPLED_RIVERS } from "../../../src/backend/deepcfr/turn-river-cv.js";
import { turnRiverPay115Options } from "../../../src/backend/deepcfr/turn-river-pay115.js";

describe("Node Deep CFR heads-up turn subgame search", () => {
  it("handles multi-raise off-tree flop histories without leaking hidden river cards on wet boards", () => {
    const f = { type: "fold" };
    const c = { type: "call" };
    const { state } = reconstructStateFromRequest({
      id: 202,
      button: 0,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: 2,
      hole: ["Ah", "Kh"],
      board: ["Qh", "Jh", "9d", "9c"],
      actions: [
        c,
        f,
        f,
        f,
        f,
        c,
        { type: "raise", to: 150 },
        { type: "raise", to: 425 },
        c,
      ],
    });
    const legal = computeLegalActions(state);
    const [b0, b1, b2, b3] = state.board;
    const dealt = new Set([b0, b1, b2, b3, ...state.hole.flat()]);
    const heartSuit = parseCard("Qh") & 3;
    const flushRiver = ALL_CARD_IDS.find(
      (id) => !dealt.has(id) && (id & 3) === heartSuit,
    );
    const brickRiver = ALL_CARD_IDS.find(
      (id) => !dealt.has(id) && (id & 3) !== heartSuit,
    );
    assert.ok(flushRiver !== undefined && brickRiver !== undefined);
    const ranges = assumedPreflopRanges(state, [2, 0]);
    const pFlushRiver = refineTurnProbs(
      { ...state, board: [b0, b1, b2, b3, flushRiver] },
      legal,
      ranges,
    );
    const pBrickRiver = refineTurnProbs(
      { ...state, board: [b0, b1, b2, b3, brickRiver] },
      legal,
      ranges,
    );
    assert.ok(pFlushRiver && pBrickRiver);
    assert.deepStrictEqual(pFlushRiver, pBrickRiver);
    let total = 0;
    for (const act of pFlushRiver.legal) {
      const p = pFlushRiver.probs[act.actionId];
      assert.ok(p !== undefined);
      total += p;
    }
    assert.ok(Math.abs(total - 1) < 1e-5);
  });

  it("incorporates distilled range-net action likelihoods into turn entry ranges", () => {
    const f = { type: "fold" };
    const c = { type: "call" };
    const actions = [
      f,
      f,
      f,
      { type: "raise", to: 250 },
      f,
      c,
      c,
      { type: "raise", to: 200 },
      c,
    ];
    const shallow = reconstructStateFromRequest({
      id: 203,
      button: 0,
      stacks: [2000, 2000, 2000, 2000, 2000, 2000],
      seat: 2,
      hole: ["As", "Kd"],
      board: ["Qh", "Jh", "9d", "4c"],
      actions,
    }).state;
    const deep = reconstructStateFromRequest({
      id: 204,
      button: 0,
      stacks: [20000, 20000, 20000, 20000, 20000, 20000],
      seat: 2,
      hole: ["As", "Kd"],
      board: ["Qh", "Jh", "9d", "4c"],
      actions,
    }).state;
    const [b0, b1, b2, b3] = shallow.board;
    const combos = buildTurnCombos([b0, b1, b2, b3], shallow.hole[2]);
    const [shallowOop, shallowIp] = estimateTurnEntryRanges(
      shallow,
      combos,
      [2, 0],
      assumedPreflopRanges(shallow, [2, 0]),
    );
    const [deepOop, deepIp] = estimateTurnEntryRanges(
      deep,
      combos,
      [2, 0],
      assumedPreflopRanges(deep, [2, 0]),
    );
    let maxDiff = 0;
    for (let i = 0; i < TURN_COMBOS; i += 1) {
      const a0 = shallowOop[i];
      const b0Val = deepOop[i];
      const a1 = shallowIp[i];
      const b1Val = deepIp[i];
      assert.ok(
        a0 !== undefined &&
          b0Val !== undefined &&
          a1 !== undefined &&
          b1Val !== undefined,
      );
      maxDiff = Math.max(maxDiff, Math.abs(a0 - b0Val), Math.abs(a1 - b1Val));
    }
    assert.ok(
      maxDiff > 1e-4,
      `distilled range net should make turn entry ranges sensitive to stack depth (maxDiff=${maxDiff})`,
    );
  });

  it("rarely folds a nut flush draw on the turn both with deep stacks and when facing a short shove", () => {
    const f = { type: "fold" };
    const c = { type: "call" };
    const preflopAndFlop = [f, f, f, { type: "raise", to: 250 }, f, c, c, c];
    /** @param {number} stack */
    const foldProbAtStack = (stack) => {
      const { state } = reconstructStateFromRequest({
        id: 205,
        button: 0,
        stacks: [stack, stack, stack, stack, stack, stack],
        seat: 0,
        hole: ["As", "Qs"],
        board: ["Ks", "9s", "4d", "2c"],
        actions: [...preflopAndFlop, { type: "raise", to: 500 }],
      });
      const legal = computeLegalActions(state);
      const refined = refineTurnProbs(
        state,
        legal,
        assumedPreflopRanges(state, [2, 0]),
      );
      assert.ok(refined);
      const foldAct = refined.legal.find((a) => a.kind === "fold");
      assert.ok(foldAct);
      const foldProb = refined.probs[foldAct.actionId];
      assert.ok(foldProb !== undefined);
      return foldProb;
    };

    const deepFold = foldProbAtStack(10000);
    const shortAllInFold = foldProbAtStack(750);
    assert.ok(
      deepFold < 0.2,
      `nut flush draw should continue deep (${deepFold})`,
    );
    assert.ok(
      shortAllInFold < 0.2,
      `nut flush draw should continue facing short jam (${shortAllInFold})`,
    );
  });

  it("bets an open-ended straight draw at normal sizes instead of jamming twelve times the pot", () => {
    const c = { type: "call" };
    const { state } = reconstructStateFromRequest({
      id: 206,
      button: 0,
      stacks: [20000, 20000, 0, 0, 0, 0],
      seat: 1,
      hole: ["Th", "4s"],
      board: ["7c", "3s", "2h", "5d"],
      actions: [{ type: "raise", to: 200 }, c, { type: "raise", to: 600 }, c],
    });
    const refined = refineTurnProbs(
      state,
      computeLegalActions(state),
      estimateHuPreflopLeafRanges(state),
    );
    assert.ok(refined);
    const allInTo = 19200;
    let allInProb = 0;
    let checkOrNormalBetProb = 0;
    for (const act of refined.legal) {
      const p = refined.probs[act.actionId];
      assert.ok(p !== undefined);
      if (act.kind === "raise" && act.raiseTo === allInTo) allInProb += p;
      else if (act.kind !== "raise" || act.raiseTo <= 1.5 * state.pot)
        checkOrNormalBetProb += p;
    }
    assert.ok(
      refined.legal.some((a) => a.kind === "raise" && a.raiseTo === allInTo),
    );
    assert.ok(allInProb < 0.15, `over-jams 12x pot (${allInProb})`);
    assert.ok(
      checkOrNormalBetProb > 0.85,
      `should check or bet at most 1.5x pot (${checkOrNormalBetProb})`,
    );
  });

  it("evaluates turn all-in leaves with exact 48-river physical showdowns", () => {
    /** @type {import("../../../src/backend/deepcfr/turn-search.js").FourCardBoard} */
    const board4 = [
      parseCard("2c"),
      parseCard("2d"),
      parseCard("2h"),
      parseCard("7s"),
    ];
    const combos = buildTurnCombos(board4, [parseCard("2s"), parseCard("Ks")]);
    const aaIdx = buildTurnCombos(board4, [
      parseCard("Ah"),
      parseCard("Ac"),
    ]).heroIdx;
    const airIdx = buildTurnCombos(board4, [
      parseCard("4c"),
      parseCard("5d"),
    ]).heroIdx;
    const r0 = new Float32Array(TURN_COMBOS);
    const r1 = new Float32Array(TURN_COMBOS);
    r0[combos.heroIdx] = 0.4;
    r0[airIdx] = 0.4;
    r0[aaIdx] = 0.2;
    r1[aaIdx] = 1;
    const opts = turnRiverPay115Options(board4, [r0, r1], combos);
    /** @type {import("../../../src/backend/deepcfr/river-tree.js").ShowdownNode} */
    const allInLeaf = {
      kind: "showdown",
      arity: 2,
      contribs: [1, 1],
      effRemRatio: 0,
    };
    const out = new Float32Array(TURN_COMBOS);
    opts.evalLeaf(allInLeaf, [r0, r1], 0, out);
    // Pot = 1 + 2*1 = 3: quads (2sKs) wins all 44 rivers -> 0.5 + 1.5 = 2.0; air loses all 44 -> 0.5 - 1.5 = -1.0
    assert.ok(Math.abs(out[combos.heroIdx] - 2.0) < 1e-4);
    assert.ok(Math.abs(out[airIdx] - -1.0) < 1e-4);
    opts.evalLeaf(allInLeaf, [r0, new Float32Array(TURN_COMBOS)], 0, out);
    assert.ok(out.every((v) => v === 0));

    // Played leaf with chips behind adds positive river betting premium for quads over checkdown (1.0)
    /** @type {import("../../../src/backend/deepcfr/river-tree.js").ShowdownNode} */
    const playedLeaf = {
      kind: "showdown",
      arity: 2,
      contribs: [0, 0],
      effRemRatio: 1,
    };
    /** @type {import("../../../src/backend/deepcfr/river-tree.js").DecisionNode} */
    const root = {
      kind: "decision",
      player: 0,
      children: [playedLeaf],
      regrets: new Float32Array(TURN_COMBOS),
      stratSum: new Float32Array(TURN_COMBOS),
      isTarget: true,
    };
    const batches = TURN_LIVE_CARDS / SAMPLED_RIVERS;
    runSubgameDcfr(root, [r0, r1], TURN_COMBOS, { ...opts, iters: batches });
    opts.evalLeaf(playedLeaf, [r0, r1], 0, out);
    assert.ok(
      out[combos.heroIdx] > 1.15,
      `expected quads river betting premium above checkdown 1.0, got ${out[combos.heroIdx]}`,
    );
    opts.evalLeaf(playedLeaf, [new Float32Array(TURN_COMBOS), r1], 0, out);
    assert.ok(Number.isFinite(out[combos.heroIdx]));

    // Mixed opponent range with shifted leaf weights: averaging all stratified batches reproduces exact 48-river values
    const mixR1 = new Float32Array(TURN_COMBOS);
    const leafR1 = new Float32Array(TURN_COMBOS);
    for (let i = 0; i < 40; i += 1) {
      mixR1[i * 25] = 1 / 40;
      leafR1[i * 25] = (i % 5 === 0 ? 3 : 0.5) / 40;
    }
    const mixOpts = turnRiverPay115Options(board4, [r0, mixR1], combos);
    const avgOut = new Float32Array(TURN_COMBOS);
    const iterOut = new Float32Array(TURN_COMBOS);
    for (let t = 1; t <= batches; t += 1) {
      mixOpts.onIter?.(t);
      mixOpts.evalLeaf(allInLeaf, [r0, leafR1], 0, iterOut);
      for (let i = 0; i < TURN_COMBOS; i += 1)
        avgOut[i] += iterOut[i] / batches;
    }
    const exactOut = new Float32Array(TURN_COMBOS);
    const idx = buildTurnRiverIndex(board4);
    evalTwoWayFold(exactOut, leafR1, 0.5, combos);
    for (let r = 0; r < TURN_LIVE_CARDS; r += 1) {
      showdownOneRiver(r, leafR1, idx, 3 / RIVER_CHANCE_DENOM, exactOut);
    }
    let maxErr = 0;
    for (let i = 0; i < TURN_COMBOS; i += 1) {
      maxErr = Math.max(maxErr, Math.abs(avgOut[i] - exactOut[i]));
    }
    assert.ok(maxErr < 1e-4, `batch average drifted from exact by ${maxErr}`);

    // Completed turn range inference uses the same exact all-in evaluator and produces valid river entry ranges
    const c = { type: "call" };
    const { state: riverState } = reconstructStateFromRequest({
      id: 205,
      button: 0,
      stacks: [200, 200, 0, 0, 0, 0],
      seat: 1,
      hole: ["As", "Kd"],
      board: ["2c", "2d", "2h", "7s", "9c"],
      actions: [c, c, c, c, c, c],
    });
    const flopCombos = buildFlopCombos(
      [board4[0], board4[1], board4[2]],
      [0, 1],
    );
    const f0 = new Float32Array(flopCombos.count).fill(1 / flopCombos.count);
    const f1 = new Float32Array(flopCombos.count).fill(1 / flopCombos.count);
    const flopLeaf = { combos: flopCombos, ranges: [f0, f1] };
    const turnLeaf = estimateHuTurnLeafRanges(riverState, flopLeaf, {
      own: () => undefined,
      opponent: () => undefined,
    });
    assert.ok(turnLeaf);
    assert.strictEqual(turnLeaf.combos.count, TURN_COMBOS);
    assert.ok(turnLeaf.ranges[0].some((v) => v > 0));
    assert.ok(turnLeaf.ranges[1].some((v) => v > 0));
  });

  it("caps deep-SPR bucket-tree overbets at 3x pot and zeroes premiums for empty buckets", () => {
    const deepTree = createBucketTree(39.5, 1).tree;
    // Open bet caps at 3x pot (c=3, pot=7), raise caps at 3x pot (c=24, stake=24.5) instead of 39.5x open-jam (stake=40).
    assert.ok(
      Math.abs(Math.max(...deepTree.stake) - 24.5) < 1e-5,
      `expected 3x-capped 2-raise max stake 24.5, got ${Math.max(...deepTree.stake)}`,
    );
    const shortTree = createBucketTree(2.0, 1).tree;
    assert.ok(Math.abs(Math.max(...shortTree.stake) - 2.5) < 1e-5);

    /** @type {import("../../../src/backend/deepcfr/turn-search.js").FourCardBoard} */
    const board4 = [
      parseCard("2c"),
      parseCard("2d"),
      parseCard("2h"),
      parseCard("7s"),
    ];
    const combos = buildTurnCombos(board4, [parseCard("2s"), parseCard("Ks")]);
    const midIdx = buildTurnCombos(board4, [
      parseCard("Jh"),
      parseCard("Jc"),
    ]).heroIdx;
    const aaIdx = buildTurnCombos(board4, [
      parseCard("Ah"),
      parseCard("Ac"),
    ]).heroIdx;
    const airIdx = buildTurnCombos(board4, [
      parseCard("4c"),
      parseCard("5d"),
    ]).heroIdx;
    const r0 = new Float32Array(TURN_COMBOS);
    const r1 = new Float32Array(TURN_COMBOS);
    // r0 only populates the top and bottom buckets; JJ sits in an empty middle bucket (zero reach).
    r0[combos.heroIdx] = 0.5;
    r0[airIdx] = 0.5;
    r1[aaIdx] = 0.5;
    r1[airIdx] = 0.5;
    const opts = turnRiverPay115Options(board4, [r0, r1], combos);
    /** @type {import("../../../src/backend/deepcfr/river-tree.js").ShowdownNode} */
    const deepLeaf = {
      kind: "showdown",
      arity: 2,
      contribs: [0, 0],
      effRemRatio: 39.5,
    };
    /** @type {import("../../../src/backend/deepcfr/river-tree.js").ShowdownNode} */
    const allInLeaf = {
      kind: "showdown",
      arity: 2,
      contribs: [0, 0],
      effRemRatio: 0,
    };
    const outDeep = new Float32Array(TURN_COMBOS);
    const outCheck = new Float32Array(TURN_COMBOS);
    opts.evalLeaf(deepLeaf, [r0, r1], 0, outDeep);
    opts.evalLeaf(allInLeaf, [r0, r1], 0, outCheck);
    assert.ok(
      Math.abs((outDeep[midIdx] ?? 0) - (outCheck[midIdx] ?? 0)) < 1e-4,
      `empty-bucket JJ should get exact checkdown value (${outDeep[midIdx]} vs ${outCheck[midIdx]})`,
    );
  });
});
