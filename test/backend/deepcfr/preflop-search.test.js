import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { atF32 } from "../../../src/backend/deepcfr/at.js";
import { parseCard } from "../../../src/backend/deepcfr/cards.js";
import {
  decideRequest,
  loadPolicyModel,
} from "../../../src/backend/deepcfr/model.js";
import {
  DEFAULT_PF_NET,
  PF_UNI_MASS,
  PREFLOP_DISJOINT,
  evalPreflopCfvLeaf,
  loadPreflopCfvNet,
  precomputePreflopCtx,
} from "../../../src/backend/deepcfr/preflop-cfv-net.js";
import {
  estimateHuPreflopLeafRanges,
  identifyPreflopSubgame,
  refinePreflopProbs,
} from "../../../src/backend/deepcfr/preflop-search.js";
import { buildFlopCombos } from "../../../src/backend/deepcfr/flop-search.js";
import {
  buildRiverCombos,
  estimateFlopEntryRanges,
  estimateRiverEntryRanges,
  estimateTurnEntryRanges,
} from "../../../src/backend/deepcfr/river-ranges.js";
import { buildTurnCombos } from "../../../src/backend/deepcfr/turn-search.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  PF_CLASS,
  RANGE_NUM_CARDS,
} from "../../../src/backend/deepcfr/river-range-features.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";
import { writeSyntheticDcp } from "./fixtures.js";

/** @param {string} a @param {string} b */
const pfCls = (a, b) =>
  PF_CLASS[parseCard(a) * RANGE_NUM_CARDS + parseCard(b)] ?? -1;
const HU = [20000, 20000, 0, 0, 0, 0];

/** @param {number} button @param {number} seat @param {string[]} hole @param {unknown[]} actions @param {number[]} [stacks] */
function mk(button, seat, hole, actions, stacks = HU) {
  const { state } = reconstructStateFromRequest({
    id: 1,
    button,
    stacks,
    seat,
    hole,
    board: [],
    actions,
  });
  return { state, legal: computeLegalActions(state) };
}

/** @param {Float32Array | undefined} probs */
function assertProbDist(probs) {
  assert.notStrictEqual(probs, undefined);
  const arr = probs ?? new Float32Array(0);
  const sum = Array.from(arr).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-5, `probabilities must sum to 1 (${sum})`);
  return arr;
}

describe("Node Deep CFR heads-up preflop search", () => {
  it("computes exact 169x169 card removal and zero-sum PCFV01 leaf values", () => {
    const [aa, aks, twos] = [
      pfCls("As", "Ad"),
      pfCls("As", "Ks"),
      pfCls("2c", "2d"),
    ];
    assert.ok(Math.abs(atF32(PREFLOP_DISJOINT, aa * 169 + aa) - 1 / 6) < 1e-6);
    assert.ok(Math.abs(atF32(PREFLOP_DISJOINT, aa * 169 + aks) - 0.5) < 1e-6);
    assert.ok(Math.abs(atF32(PREFLOP_DISJOINT, aa * 169 + twos) - 1.0) < 1e-6);
    const [ev0, ev1] = [new Float32Array(169), new Float32Array(169)];
    const ctx = precomputePreflopCtx(10);
    evalPreflopCfvLeaf(ev0, PF_UNI_MASS, PF_UNI_MASS, 0, 5, ctx);
    evalPreflopCfvLeaf(ev1, PF_UNI_MASS, PF_UNI_MASS, 1, 5, ctx);
    let [dot0, dot1] = [0, 0];
    for (let i = 0; i < 169; i += 1) {
      dot0 += atF32(PF_UNI_MASS, i) * atF32(ev0, i);
      dot1 += atF32(PF_UNI_MASS, i) * atF32(ev1, i);
    }
    assert.ok(Math.abs(dot0 + dot1) < 1e-4 && dot1 > dot0);
    evalPreflopCfvLeaf(
      ev0,
      new Float32Array(169),
      new Float32Array(169),
      0,
      2,
      precomputePreflopCtx(-1),
    );
    assert.ok(Number.isFinite(atF32(ev0, aa)));
    assert.strictEqual(loadPreflopCfvNet().hiddenDim, DEFAULT_PF_NET.hiddenDim);
  });

  it("refines HU SB root opens and caches equilibrium tables across hole cards", () => {
    const sbAA = mk(0, 0, ["As", "Ad"], []);
    const pAA = assertProbDist(refinePreflopProbs(sbAA.state, sbAA.legal));
    assert.ok(atF32(pAA, 0) < 0.01 && atF32(pAA, 2) + atF32(pAA, 5) > 0.5);
    // Second hole card at the exact same root history hits the ring-buffer cache.
    const sb72 = mk(1, 1, ["7c", "2d"], []);
    const p72 = assertProbDist(refinePreflopProbs(sb72.state, sb72.legal));
    assert.ok(atF32(pAA, 2) > 2 * atF32(p72, 2));
    // Cache hit matches a fresh uncached net instance identically.
    const freshNet = loadPreflopCfvNet();
    const p72Fresh = assertProbDist(
      refinePreflopProbs(sb72.state, sb72.legal, freshNet),
    );
    assert.deepStrictEqual(p72, p72Fresh);
  });

  it("solves multi-action HU preflop lines including off-tree raises, limps, iso-raises, and all-in jams", () => {
    // BB facing off-tree 2.2 BB open with AA defends aggressively (almost never folds).
    const bbVsOpen = mk(0, 1, ["As", "Ad"], [{ type: "raise", to: 220 }]);
    const pBbOpen = assertProbDist(
      refinePreflopProbs(bbVsOpen.state, bbVsOpen.legal),
    );
    assert.ok(atF32(pBbOpen, 0) < 0.01);

    // BB facing limp with AA iso-raises at high frequency.
    const bbVsLimp = mk(0, 1, ["As", "Ad"], [{ type: "call" }]);
    const pBbLimp = assertProbDist(
      refinePreflopProbs(bbVsLimp.state, bbVsLimp.legal),
    );
    assert.ok(atF32(pBbLimp, 1) < 0.5);

    // SB facing BB 4.5 BB iso-raise after limping (with AA and off-eq 72o).
    const sbVsIso = mk(
      0,
      0,
      ["As", "Ad"],
      [{ type: "call" }, { type: "raise", to: 450 }],
    );
    const pSbIso = assertProbDist(
      refinePreflopProbs(sbVsIso.state, sbVsIso.legal),
    );
    assert.ok(atF32(pSbIso, 0) < 0.05);

    // Short-stack 4 BB BB facing SB all-in jam (tests near-all-in branch + short stack).
    const bbVsJam = mk(
      0,
      1,
      ["As", "Ad"],
      [{ type: "raise", to: 400 }],
      [400, 400, 0, 0, 0, 0],
    );
    const pBbJam = assertProbDist(
      refinePreflopProbs(bbVsJam.state, bbVsJam.legal),
    );
    assert.ok(atF32(pBbJam, 1) > 0.9);
  });

  it("handles zero-reach off-equilibrium hands via regret fallback and falls back to blueprint on unsupported states", () => {
    // Synthetic net where SB always loses at showdown -> SB folds 100% at root (zero reach to 3-bet nodes).
    const headB = new Float32Array(DEFAULT_PF_NET.headB.length);
    headB.fill(100, 0, 169);
    headB.fill(-100, 169, 338);
    const sbLosesNet = {
      ...DEFAULT_PF_NET,
      ctxW: new Float32Array(DEFAULT_PF_NET.ctxW.length),
      ctxB: new Float32Array(DEFAULT_PF_NET.ctxB.length),
      rangeW: new Float32Array(DEFAULT_PF_NET.rangeW.length),
      fc2W: new Float32Array(DEFAULT_PF_NET.fc2W.length),
      fc2B: new Float32Array(DEFAULT_PF_NET.fc2B.length),
      fc3W: new Float32Array(DEFAULT_PF_NET.fc3W.length),
      fc3B: new Float32Array(DEFAULT_PF_NET.fc3B.length),
      headW: new Float32Array(DEFAULT_PF_NET.headW.length),
      headB,
      h0: new Float32Array(DEFAULT_PF_NET.hiddenDim),
      hMid: new Float32Array(DEFAULT_PF_NET.hiddenDim),
      h1: new Float32Array(DEFAULT_PF_NET.hiddenDim),
    };
    // Facing BB 200 BB jam: SB reach is 0 (stratSum=0) while BB reach > 0 -> falls back to positive regrets (100% fold).
    const sbVsJam = mk(
      0,
      0,
      ["As", "Ad"],
      [
        { type: "raise", to: 250 },
        { type: "raise", to: 20000 },
      ],
    );
    const pRegret = assertProbDist(
      refinePreflopProbs(sbVsJam.state, sbVsJam.legal, sbLosesNet),
    );
    assert.strictEqual(atF32(pRegret, 0), 1);

    // Facing BB iso-raise after limping: both SB and BB reaches are 0 -> both stratSum and regrets are 0 -> undefined fallback.
    const sbVsIsoZeroReach = mk(
      0,
      0,
      ["As", "Ad"],
      [{ type: "call" }, { type: "raise", to: 450 }],
    );
    assert.strictEqual(
      refinePreflopProbs(
        sbVsIsoZeroReach.state,
        sbVsIsoZeroReach.legal,
        sbLosesNet,
      ),
      undefined,
    );

    // Real net: SB holding 72o facing BB 3-bet folds at high frequency.
    const sb72Vs3bet = mk(
      0,
      0,
      ["7c", "2d"],
      [
        { type: "raise", to: 250 },
        { type: "raise", to: 1000 },
      ],
    );
    const p72Vs3bet = assertProbDist(
      refinePreflopProbs(sb72Vs3bet.state, sb72Vs3bet.legal),
    );
    assert.ok(atF32(p72Vs3bet, 0) > 0.5);

    const sbAA = mk(0, 0, ["As", "Ad"], []);
    const sixMax = mk(
      0,
      3,
      ["As", "Ad"],
      [],
      [10000, 10000, 10000, 10000, 10000, 10000],
    );
    for (const s of [
      { ...sbAA.state, street: /** @type {const} */ (1) },
      { ...sbAA.state, phase: /** @type {const} */ ({ kind: "terminal" }) },
      sixMax.state,
      mk(0, 0, ["As", "Ad"], [], [100, 20000, 0, 0, 0, 0]).state,
    ]) {
      assert.strictEqual(identifyPreflopSubgame(s), undefined);
    }
    assert.strictEqual(
      refinePreflopProbs(sixMax.state, sixMax.legal),
      undefined,
    );

    // End-to-end decideRequest returns source="search" on HU preflop.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-pf-"));
    try {
      const dcp = path.join(dir, "m.dcp");
      writeSyntheticDcp(dcp);
      const model = loadPolicyModel(dcp);
      const resp = decideRequest(model, {
        id: 401,
        button: 0,
        stacks: HU,
        seat: 1,
        hole: ["As", "Ad"],
        board: [],
        actions: [{ type: "raise", to: 220 }],
      });
      assert.strictEqual(resp.source, "search");
      assert.strictEqual(
        resp.strategy.find((c) => c.type === "fold"),
        undefined,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("5-bets aces instead of flatting a 4-bet 200 BB deep", () => {
    const { state } = reconstructStateFromRequest({
      id: 409,
      button: 0,
      stacks: HU,
      seat: 1,
      hole: ["As", "Ad"],
      board: ["Kh", "9s", "4d"],
      actions: [
        { type: "raise", to: 250 },
        { type: "raise", to: 1000 },
        { type: "raise", to: 2400 },
        { type: "call" },
      ],
    });
    const flatRange = estimateHuPreflopLeafRanges(state)?.[0];
    assert.ok(flatRange);
    assert.ok(atF32(flatRange, pfCls("As", "Ad")) < 0.1);
  });

  it("propagates cached HU preflop equilibrium ranges into flop, turn, and river entry ranges", () => {
    const flopState = reconstructStateFromRequest({
      id: 410,
      button: 0,
      stacks: HU,
      seat: 1,
      hole: ["As", "Ad"],
      board: ["Kh", "9s", "4d"],
      actions: [{ type: "raise", to: 250 }, { type: "call" }],
    }).state;
    const leafRanges = estimateHuPreflopLeafRanges(flopState);
    assert.ok(leafRanges !== undefined);
    // Second call hits the leaf-range ring-buffer cache identically.
    assert.strictEqual(estimateHuPreflopLeafRanges(flopState), leafRanges);
    const [rBb, rSb] = leafRanges;
    const [aa, sevenTwo] = [pfCls("As", "Ad"), pfCls("7c", "2d")];
    assert.ok(
      atF32(rSb, aa) > atF32(rSb, sevenTwo) * 2,
      `SB open range should weight AA well above 72o (${atF32(rSb, aa)} vs ${atF32(rSb, sevenTwo)})`,
    );
    assert.ok(atF32(rBb, aa) > 0 && atF32(rBb, sevenTwo) >= 0.0099);

    /** @param {{ c0: readonly number[], c1: readonly number[] }} combos @param {string} x @param {string} y */
    const idxOf = (combos, x, y) => {
      const [lo, hi] = [parseCard(x), parseCard(y)].sort((a, b) => a - b);
      return combos.c0.findIndex((c, i) => c === lo && combos.c1[i] === hi);
    };

    // Flop entry ranges map rBb -> BB (OOP) and rSb -> SB (IP) in exact class-weight ratios.
    const fCombos = buildFlopCombos(
      [flopState.board[0], flopState.board[1], flopState.board[2]],
      flopState.hole[1],
    );
    const [fOop, fIp] = estimateFlopEntryRanges(
      flopState,
      fCombos,
      [1, 0],
      leafRanges,
    );
    const [fAA, f72] = [idxOf(fCombos, "As", "Ad"), idxOf(fCombos, "7c", "2d")];
    assert.ok(
      Math.abs(
        atF32(fIp, fAA) / atF32(fIp, f72) -
          atF32(rSb, aa) / atF32(rSb, sevenTwo),
      ) < 1e-4,
    );
    assert.ok(
      Math.abs(
        atF32(fOop, fAA) / atF32(fOop, f72) -
          atF32(rBb, aa) / atF32(rBb, sevenTwo),
      ) < 1e-4,
    );

    // Turn entry ranges start from HU preflop equilibrium ranges and apply flop betting updates.
    const turnState = reconstructStateFromRequest({
      id: 411,
      button: 0,
      stacks: HU,
      seat: 1,
      hole: ["As", "Ad"],
      board: ["Kh", "9s", "4d", "2c"],
      actions: [
        { type: "raise", to: 250 },
        { type: "call" },
        { type: "call" },
        { type: "raise", to: 250 },
        { type: "call" },
      ],
    }).state;
    const tCombos = buildTurnCombos(
      [
        turnState.board[0],
        turnState.board[1],
        turnState.board[2],
        turnState.board[3],
      ],
      turnState.hole[1],
    );
    const [tOop, tIp] = estimateTurnEntryRanges(
      turnState,
      tCombos,
      [1, 0],
      leafRanges,
    );
    const [tAA, t72] = [idxOf(tCombos, "As", "Ad"), idxOf(tCombos, "7c", "3d")];
    const pfRatioSb = atF32(rSb, aa) / atF32(rSb, pfCls("7c", "3d"));
    const pfRatioBb = atF32(rBb, aa) / atF32(rBb, pfCls("7c", "3d"));
    assert.ok(atF32(tIp, tAA) / atF32(tIp, t72) > pfRatioSb);
    assert.ok(atF32(tOop, tAA) / atF32(tOop, t72) > pfRatioBb);

    // River entry ranges further incorporate turn betting actions on top of preflop equilibrium ranges.
    const riverState = reconstructStateFromRequest({
      id: 412,
      button: 0,
      stacks: HU,
      seat: 1,
      hole: ["As", "Ad"],
      board: ["Kh", "9s", "4d", "2c", "7h"],
      actions: [
        { type: "raise", to: 250 },
        { type: "call" },
        { type: "call" },
        { type: "raise", to: 250 },
        { type: "call" },
        { type: "call" },
        { type: "raise", to: 500 },
        { type: "call" },
      ],
    }).state;
    const rCombos = buildRiverCombos(riverState.board, riverState.hole[1]);
    const [rOop, rIp] = estimateRiverEntryRanges(
      riverState,
      rCombos,
      [1, 0],
      leafRanges,
    );
    const [rAA, r72] = [idxOf(rCombos, "As", "Ad"), idxOf(rCombos, "7c", "3d")];
    assert.ok(
      atF32(rIp, rAA) / atF32(rIp, r72) > atF32(tIp, tAA) / atF32(tIp, t72),
    );
    assert.ok(
      atF32(rOop, rAA) / atF32(rOop, r72) > atF32(tOop, tAA) / atF32(tOop, t72),
    );

    // Zero-reach and zero-regret fallback paths on synthetic sbLosesNet still produce valid floored ranges.
    const headB = new Float32Array(DEFAULT_PF_NET.headB.length);
    headB.fill(100, 0, 169);
    headB.fill(-100, 169, 338);
    const sbLosesNet = {
      ...DEFAULT_PF_NET,
      ctxW: new Float32Array(DEFAULT_PF_NET.ctxW.length),
      ctxB: new Float32Array(DEFAULT_PF_NET.ctxB.length),
      rangeW: new Float32Array(DEFAULT_PF_NET.rangeW.length),
      fc2W: new Float32Array(DEFAULT_PF_NET.fc2W.length),
      fc2B: new Float32Array(DEFAULT_PF_NET.fc2B.length),
      fc3W: new Float32Array(DEFAULT_PF_NET.fc3W.length),
      fc3B: new Float32Array(DEFAULT_PF_NET.fc3B.length),
      headW: new Float32Array(DEFAULT_PF_NET.headW.length),
      headB,
      h0: new Float32Array(DEFAULT_PF_NET.hiddenDim),
      hMid: new Float32Array(DEFAULT_PF_NET.hiddenDim),
      h1: new Float32Array(DEFAULT_PF_NET.hiddenDim),
    };
    const threeBetFlop = reconstructStateFromRequest({
      id: 413,
      button: 0,
      stacks: HU,
      seat: 1,
      hole: ["As", "Ad"],
      board: ["Kh", "9s", "4d"],
      actions: [
        { type: "raise", to: 250 },
        { type: "raise", to: 1000 },
        { type: "call" },
      ],
    }).state;
    const synthRanges = estimateHuPreflopLeafRanges(threeBetFlop, sbLosesNet);
    assert.ok(
      synthRanges !== undefined &&
        atF32(synthRanges[0], aa) > 0 &&
        atF32(synthRanges[1], aa) > 0,
    );
    // Near-all-in 9.96 BB 3-bet (deduplicated with 10 BB shove) keeps BB reach > 0 while SB reach = 0 -> exercises regrets fallback.
    const nearJamFlop = reconstructStateFromRequest({
      id: 415,
      button: 0,
      stacks: [1000, 1000, 0, 0, 0, 0],
      seat: 1,
      hole: ["As", "Ad"],
      board: ["Kh", "9s", "4d"],
      actions: [
        { type: "raise", to: 250 },
        { type: "raise", to: 996 },
        { type: "call" },
      ],
    }).state;
    const regRanges = estimateHuPreflopLeafRanges(nearJamFlop, sbLosesNet);
    assert.ok(regRanges !== undefined && atF32(regRanges[1], aa) > 0);
    // Postflop actions after street 0 stop preflop history extraction cleanly (hits same cache key).
    assert.strictEqual(estimateHuPreflopLeafRanges(turnState), leafRanges);

    // Returns undefined on preflop, terminal, or non-HU states.
    assert.strictEqual(
      estimateHuPreflopLeafRanges(mk(0, 0, ["As", "Ad"], []).state),
      undefined,
    );
    assert.strictEqual(
      estimateHuPreflopLeafRanges({
        ...flopState,
        phase: /** @type {const} */ ({ kind: "terminal" }),
      }),
      undefined,
    );
    assert.strictEqual(
      estimateHuPreflopLeafRanges(
        reconstructStateFromRequest({
          id: 414,
          button: 0,
          stacks: [10000, 10000, 10000, 10000, 10000, 10000],
          seat: 2,
          hole: ["As", "Ad"],
          board: ["Kh", "9s", "4d"],
          actions: [
            { type: "fold" },
            { type: "fold" },
            { type: "fold" },
            { type: "raise", to: 250 },
            { type: "fold" },
            { type: "call" },
          ],
        }).state,
      ),
      undefined,
    );
  });
});
