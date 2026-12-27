import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { atF32 } from "../../../src/backend/deepcfr/at.js";
import { ALL_CARD_IDS, parseCard } from "../../../src/backend/deepcfr/cards.js";
import {
  FLOP_LIVE_CARDS,
  RIVERS_PER_TURN,
  TURN_CHANCE_DENOM,
  buildFlopRunoutIndex,
} from "../../../src/backend/deepcfr/flop-runout-index.js";
import { evalTwoWayFold } from "../../../src/backend/deepcfr/river-terminals.js";
import {
  RIVER_CHANCE_DENOM,
  TURN_LIVE_CARDS,
  showdownOneRiver,
} from "../../../src/backend/deepcfr/turn-river-index.js";
import {
  buildFlopBoardClusters,
  buildFlopCombos,
  refineFlopProbs,
} from "../../../src/backend/deepcfr/flop-search.js";
import { flopPay115Options } from "../../../src/backend/deepcfr/flop-pay115.js";
import { runSubgameDcfr } from "../../../src/backend/deepcfr/river-search.js";
import {
  decideRequest,
  loadPolicyModel,
} from "../../../src/backend/deepcfr/model.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  FLOP_COMBOS,
  estimateFlopEntryRanges,
} from "../../../src/backend/deepcfr/river-ranges.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";
import { writeSyntheticDcp } from "./fixtures.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** @typedef {import("../../../src/backend/deepcfr/cards.js").CardId} CardId */

/** @param {string} s @returns {readonly [CardId, CardId, CardId]} */
const flop = (s) => {
  const [a = "2c", b = "2d", c = "2h"] = s.split(" ");
  return [parseCard(a), parseCard(b), parseCard(c)];
};

/** @param {{ c0: CardId[], c1: CardId[] }} combos @param {string} x @param {string} y */
const pairIdx = (combos, x, y) => {
  const [lo, hi] = [parseCard(x), parseCard(y)].sort((u, v) => u - v);
  return combos.c0.findIndex((a, i) => a === lo && combos.c1[i] === hi);
};

describe("Node Deep CFR heads-up flop subgame search", () => {
  it("extracts exact flop board features and 64-cluster IDs across wet, wheel, and paired flops", () => {
    const b1 = flop("Ah 8h 3c");
    const c1 = buildFlopCombos(b1, [parseCard("As"), parseCard("Ad")]);
    assert.strictEqual(c1.c0.length, FLOP_COMBOS);
    const { boardFeats, clusters } = buildFlopBoardClusters(b1, c1);
    assert.ok(Math.abs((boardFeats[0] ?? 0) - 2 / 3) < 1e-6);
    assert.strictEqual(boardFeats[1], 1);
    assert.strictEqual(boardFeats[3], 0);
    assert.strictEqual(boardFeats[7], 1);
    const cl = (/** @type {string} */ x, /** @type {string} */ y) =>
      clusters[pairIdx(c1, x, y)] ?? -1;
    assert.strictEqual(cl("Kh", "Qh") & 3, 3);
    assert.strictEqual(cl("7h", "6h") & 3, 2);
    assert.strictEqual(cl("5d", "4s") & 3, 1);
    assert.strictEqual(cl("As", "Ad"), 15 * 4);

    const wheel = flop("Ah 3d 2c");
    const rW = buildFlopBoardClusters(
      wheel,
      buildFlopCombos(wheel, [parseCard("Ks"), parseCard("Kd")]),
    );
    assert.ok((rW.boardFeats[6] ?? 0) > 0);
    const paired = flop("9s 9d 5c");
    const rP = buildFlopBoardClusters(
      paired,
      buildFlopCombos(paired, [parseCard("As"), parseCard("Ks")]),
    );
    assert.strictEqual(rP.boardFeats[3], 1);
    assert.strictEqual(rP.boardFeats[7], 0);
    const conn = flop("Jh Td 9c");
    const rC = buildFlopBoardClusters(
      conn,
      buildFlopCombos(conn, [parseCard("As"), parseCard("Ks")]),
    );
    assert.ok((rC.boardFeats[6] ?? 0) > 0);
  });

  it("refines heads-up flop decisions without peeking at hidden turn/river cards and falls back multiway", () => {
    const f = { type: "fold" };
    const c = { type: "call" };
    const { state } = reconstructStateFromRequest({
      id: 301,
      button: 0,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: 0,
      hole: ["As", "Ad"],
      board: ["Ah", "8h", "3c"],
      actions: [f, f, f, { type: "raise", to: 250 }, f, c, c],
    });
    const legal = computeLegalActions(state);

    const [b0, b1, b2] = state.board;
    const dealt = new Set([b0, b1, b2, ...state.hole.flat()]);
    const unseen = ALL_CARD_IDS.filter((id) => !dealt.has(id));
    const [tA, rA, tB, rB] = unseen;
    assert.ok(
      tA !== undefined &&
        rA !== undefined &&
        tB !== undefined &&
        rB !== undefined,
    );
    const pA = refineFlopProbs(
      { ...state, board: [b0, b1, b2, tA, rA] },
      legal,
    );
    const pB = refineFlopProbs(
      { ...state, board: [b0, b1, b2, tB, rB] },
      legal,
    );
    assert.ok(pA && pB);
    assert.deepStrictEqual(pA, pB);
    let total = 0;
    for (const act of pA.legal) total += pA.probs[act.actionId] ?? 0;
    assert.ok(Math.abs(total - 1) < 1e-5);
    // Unshackled DCFR equilibrium bets top set on Ah 8h 3c rather than passively checking.
    assert.ok(
      (pA.probs[1] ?? 1) < 0.85,
      `top set should bet actively on flop (${pA.probs[1]})`,
    );

    const [rOop, rIp] = estimateFlopEntryRanges(
      state,
      buildFlopCombos([b0, b1, b2], state.hole[0]),
      [2, 0],
    );
    assert.strictEqual(rOop.length, FLOP_COMBOS);
    assert.strictEqual(rIp.length, FLOP_COMBOS);

    // Non-flop and multiway flop fall back cleanly to blueprint.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-flop-"));
    try {
      const dcp = path.join(dir, "m.dcp");
      writeSyntheticDcp(dcp);
      const model = loadPolicyModel(dcp);
      const huResp = decideRequest(model, {
        id: 302,
        button: 0,
        stacks: [10000, 10000, 10000, 10000, 10000, 10000],
        seat: 0,
        hole: ["As", "Qs"],
        board: ["Ks", "9s", "4d"],
        actions: [
          f,
          f,
          f,
          { type: "raise", to: 250 },
          f,
          c,
          { type: "raise", to: 400 },
        ],
      });
      assert.strictEqual(huResp.source, "search");
      const foldChoice = huResp.strategy.find((ch) => ch.type === "fold");
      assert.ok((foldChoice?.p ?? 0) < 0.2);

      const mwResp = decideRequest(model, {
        id: 303,
        button: 0,
        stacks: [10000, 10000, 10000, 10000, 10000, 10000],
        seat: 2,
        hole: ["As", "Kd"],
        board: ["Ah", "7c", "2d"],
        actions: [{ type: "raise", to: 250 }, f, f, c, f, c],
      });
      assert.strictEqual(mwResp.source, "blueprint");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("evaluates flop all-in and played leaves with co-adapted turn pay115 premiums", () => {
    const board3 = flop("2c 2d 2h");
    const combos = buildFlopCombos(board3, [parseCard("2s"), parseCard("Ks")]);
    const aaIdx = pairIdx(combos, "Ah", "Ac");
    const [r0, r1, out0, out1] = Array.from(
      { length: 4 },
      () => new Float32Array(FLOP_COMBOS),
    );
    assert.ok(r0 && r1 && out0 && out1);
    r0[combos.heroIdx] = r0[pairIdx(combos, "4c", "5d")] = 0.4;
    r0[aaIdx] = 0.2;
    r1[aaIdx] = 1;
    const opts = flopPay115Options(board3, [r0, r1], combos);
    assert.ok(opts.evalBoth && opts.onIter);
    const sd = (/** @type {number} */ c, /** @type {number} */ rem) =>
      /** @type {const} */ ({
        kind: "showdown",
        arity: 2,
        contribs: [c, c],
        effRemRatio: rem,
      });
    const zero = new Float32Array(FLOP_COMBOS);
    opts.evalBoth(sd(1, 0), [r0, r1], out0, out1);
    assert.ok(Math.abs(atF32(out0, combos.heroIdx) - 2.0) < 0.05);
    opts.evalBoth(sd(1, 0), [zero, zero], out0, out1);
    assert.ok(out0.every((v) => v === 0) && out1.every((v) => v === 0));
    const played = sd(0, 2);
    const dec = {
      kind: /** @type {const} */ ("decision"),
      player: /** @type {const} */ (0),
      children: [played],
      regrets: new Float32Array(FLOP_COMBOS),
      stratSum: new Float32Array(FLOP_COMBOS),
      isTarget: true,
    };
    runSubgameDcfr(dec, [r0, r1], FLOP_COMBOS, { ...opts, iters: 9 });
    opts.evalBoth(played, [r0, r1], out0, out1);
    assert.ok(atF32(out0, combos.heroIdx) > 1.15);
    opts.evalBoth(played, [zero, r1], out0, out1);
    assert.ok(Number.isFinite(atF32(out0, combos.heroIdx)));
    opts.evalBoth(played, [r0, zero], out0, out1);
    assert.ok(Number.isFinite(atF32(out1, aaIdx)));
    const blk0 = new Float32Array(FLOP_COMBOS);
    const blk1 = new Float32Array(FLOP_COMBOS);
    blk0[pairIdx(combos, "Ah", "Kh")] = 1;
    blk1[pairIdx(combos, "Ah", "Qd")] = 1;
    for (let t = 1; t <= 10; t += 1) {
      opts.onIter(t);
      opts.evalBoth(played, [blk0, blk1], out0, out1);
    }
    assert.ok(Number.isFinite(atF32(out0, pairIdx(combos, "Ah", "Kh"))));
  });

  it("reproduces exact 196-board flop all-in values when averaging all 49 equal-weight CV batches", () => {
    const board3 = flop("2c 2d 2h");
    const combos = buildFlopCombos(board3, [parseCard("2s"), parseCard("Ks")]);
    const r0 = new Float32Array(FLOP_COMBOS);
    r0[combos.heroIdx] = 1;
    const mixR1 = new Float32Array(FLOP_COMBOS);
    const leafR1 = new Float32Array(FLOP_COMBOS);
    for (let i = 0; i < 40; i += 1) {
      mixR1[i * 25] = 1 / 40;
      leafR1[i * 25] = (i % 5 === 0 ? 3 : 0.5) / 40;
    }
    const mixOpts = flopPay115Options(board3, [r0, mixR1], combos);
    assert.ok(mixOpts.evalBoth);
    const allIn = /** @type {const} */ ({
      kind: "showdown",
      arity: 2,
      contribs: [1, 1],
      effRemRatio: 0,
    });
    const avgOut = new Float32Array(FLOP_COMBOS);
    const iterOut = new Float32Array(FLOP_COMBOS);
    const scratch1 = new Float32Array(FLOP_COMBOS);
    for (let t = 1; t <= FLOP_LIVE_CARDS; t += 1) {
      mixOpts.onIter?.(t);
      mixOpts.evalBoth(allIn, [r0, leafR1], iterOut, scratch1);
      for (let i = 0; i < FLOP_COMBOS; i += 1) {
        avgOut[i] = atF32(avgOut, i) + atF32(iterOut, i) / FLOP_LIVE_CARDS;
      }
    }
    const exactOut = new Float32Array(FLOP_COMBOS);
    const idx = buildFlopRunoutIndex(board3);
    evalTwoWayFold(exactOut, leafR1, 0.5, combos);
    const exactScale =
      (3 * (TURN_LIVE_CARDS / RIVERS_PER_TURN)) /
      (TURN_CHANCE_DENOM * RIVER_CHANCE_DENOM);
    for (let bid = 0; bid < FLOP_LIVE_CARDS * RIVERS_PER_TURN; bid += 1) {
      showdownOneRiver(bid, leafR1, idx, exactScale, exactOut);
    }
    let maxErr = 0;
    for (let i = 0; i < FLOP_COMBOS; i += 1) {
      maxErr = Math.max(
        maxErr,
        Math.abs(atF32(avgOut, i) - atF32(exactOut, i)),
      );
    }
    assert.ok(
      maxErr < 1e-4,
      `49-batch CV average drifted from exact by ${maxErr}`,
    );
  });

  it("captures river implied odds for a turn underdog draw via turn-to-river bucket transitions", () => {
    const board3 = flop("Qh 8h 3c");
    const combos = buildFlopCombos(board3, [parseCard("Ah"), parseCard("Kh")]);
    const r0 = new Float32Array(FLOP_COMBOS);
    const r1 = new Float32Array(FLOP_COMBOS);
    r0[combos.heroIdx] = 0.5;
    r0[pairIdx(combos, "7c", "6d")] = 0.5;
    r1[pairIdx(combos, "As", "Ad")] = 1;
    const opts = flopPay115Options(board3, [r0, r1], combos);
    assert.ok(opts.evalBoth);
    const allIn = /** @type {const} */ ({
      kind: "showdown",
      arity: 2,
      contribs: [0, 0],
      effRemRatio: 0,
    });
    const deep = /** @type {const} */ ({
      kind: "showdown",
      arity: 2,
      contribs: [0, 0],
      effRemRatio: 4,
    });
    const outCheck0 = new Float32Array(FLOP_COMBOS);
    const outCheck1 = new Float32Array(FLOP_COMBOS);
    const outDeep0 = new Float32Array(FLOP_COMBOS);
    const outDeep1 = new Float32Array(FLOP_COMBOS);
    opts.evalBoth(allIn, [r0, r1], outCheck0, outCheck1);
    const dec = {
      kind: /** @type {const} */ ("decision"),
      player: /** @type {const} */ (0),
      children: [deep],
      regrets: new Float32Array(FLOP_COMBOS),
      stratSum: new Float32Array(FLOP_COMBOS),
      isTarget: true,
    };
    runSubgameDcfr(dec, [r0, r1], FLOP_COMBOS, { ...opts, iters: 18 });
    opts.evalBoth(deep, [r0, r1], outDeep0, outDeep1);
    // AhKh trails AA on average turn equity (~39%), so only river transitions + river betting give positive implied odds.
    assert.ok(
      atF32(outDeep0, combos.heroIdx) - atF32(outCheck0, combos.heroIdx) > 0.02,
    );
    assert.ok(Number.isFinite(atF32(outDeep1, pairIdx(combos, "As", "Ad"))));
  });

  it("separates equal-equity flush draws from made pairs by river variance in hybrid turn buckets", () => {
    const board3 = flop("Qh 8h 3c");
    const combos = buildFlopCombos(board3, [parseCard("Jh"), parseCard("Th")]);
    const drawIdx = combos.heroIdx;
    const madeIdx = pairIdx(combos, "9s", "9d");
    const r0 = new Float32Array(FLOP_COMBOS);
    const r1 = new Float32Array(FLOP_COMBOS);
    r0[drawIdx] = 0.5;
    r0[madeIdx] = 0.5;
    r1[pairIdx(combos, "As", "Ad")] = 0.5;
    r1[pairIdx(combos, "4c", "4d")] = 0.5;
    const opts = flopPay115Options(board3, [r0, r1], combos);
    assert.ok(opts.evalBoth && opts.onIter);
    const allIn = /** @type {const} */ ({
      kind: "showdown",
      arity: 2,
      contribs: [0, 0],
      effRemRatio: 0,
    });
    const deep = /** @type {const} */ ({
      kind: "showdown",
      arity: 2,
      contribs: [0, 0],
      effRemRatio: 4,
    });
    const dec = {
      kind: /** @type {const} */ ("decision"),
      player: /** @type {const} */ (0),
      children: [deep],
      regrets: new Float32Array(FLOP_COMBOS),
      stratSum: new Float32Array(FLOP_COMBOS),
      isTarget: true,
    };
    runSubgameDcfr(dec, [r0, r1], FLOP_COMBOS, { ...opts, iters: 49 });
    const outCheck = new Float32Array(FLOP_COMBOS);
    const outDeep = new Float32Array(FLOP_COMBOS);
    const scratch1 = new Float32Array(FLOP_COMBOS);
    opts.onIter(2);
    opts.evalBoth(allIn, [r0, r1], outCheck, scratch1);
    opts.evalBoth(deep, [r0, r1], outDeep, scratch1);
    const drawGain = atF32(outDeep, drawIdx) - atF32(outCheck, drawIdx);
    const madeGain = atF32(outDeep, madeIdx) - atF32(outCheck, madeIdx);
    // JhTh and 99 share ~50% equity vs {AA, 44}, so splitting mid-band buckets by river variance widens draw vs made separation.
    assert.ok(drawGain > 0.045, `draw gain ${drawGain}`);
    assert.ok(
      drawGain - madeGain > 0.315,
      `hybrid draw-vs-made gap ${drawGain - madeGain}`,
    );
  });

  it("keeps deep 200 BB flop continuation leaves bounded instead of injecting 39.5x pot jam spikes", () => {
    const board3 = flop("Ts 9d 3c");
    const combos = buildFlopCombos(board3, [parseCard("Js"), parseCard("6s")]);
    const r0 = new Float32Array(FLOP_COMBOS).fill(1 / FLOP_COMBOS);
    const r1 = new Float32Array(FLOP_COMBOS).fill(1 / FLOP_COMBOS);
    const opts = flopPay115Options(board3, [r0, r1], combos);
    assert.ok(opts.evalBoth);
    const deep = /** @type {const} */ ({
      kind: "showdown",
      arity: 2,
      contribs: [0, 0],
      effRemRatio: 39.5,
    });
    const out0 = new Float32Array(FLOP_COMBOS);
    const out1 = new Float32Array(FLOP_COMBOS);
    opts.evalBoth(deep, [r0, r1], out0, out1);
    let maxAbs = 0;
    for (let i = 0; i < FLOP_COMBOS; i += 1) {
      maxAbs = Math.max(
        maxAbs,
        Math.abs(atF32(out0, i)),
        Math.abs(atF32(out1, i)),
      );
    }
    assert.ok(
      maxAbs < 5,
      `deep 39.5 SPR flop leaf should stay bounded without jam spikes (maxAbs=${maxAbs})`,
    );
  });
});
