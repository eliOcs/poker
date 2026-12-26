import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ALL_CARD_IDS, parseCard } from "../../../src/backend/deepcfr/cards.js";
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
    const [r0, r1, out] = Array.from(
      { length: 3 },
      () => new Float32Array(FLOP_COMBOS),
    );
    assert.ok(r0 && r1 && out);
    r0[combos.heroIdx] = r0[pairIdx(combos, "4c", "5d")] = 0.4;
    r0[aaIdx] = 0.2;
    r1[aaIdx] = 1;
    const opts = flopPay115Options(board3, combos);
    const sd = (/** @type {number} */ c, /** @type {number} */ rem) =>
      /** @type {const} */ ({
        kind: "showdown",
        arity: 2,
        contribs: [c, c],
        effRemRatio: rem,
      });
    let quadsSum = 0;
    for (let t = 1; t <= 7; t += 1) {
      opts.onIter?.(t);
      opts.evalLeaf(sd(1, 0), [r0, r1], 0, out);
      quadsSum += out[combos.heroIdx] ?? 0;
    }
    assert.ok(Math.abs(quadsSum / 7 - 2.0) < 0.05);
    opts.evalLeaf(sd(1, 0), [r0, new Float32Array(FLOP_COMBOS)], 0, out);
    assert.ok(out.every((v) => v === 0));
    const played = sd(0, 2);
    const dec = {
      kind: /** @type {const} */ ("decision"),
      player: /** @type {const} */ (0),
      children: [played],
      regrets: new Float32Array(FLOP_COMBOS),
      stratSum: new Float32Array(FLOP_COMBOS),
      isTarget: true,
    };
    runSubgameDcfr(dec, [r0, r1], FLOP_COMBOS, { ...opts, iters: 7 });
    opts.evalLeaf(played, [r0, r1], 0, out);
    assert.ok((out[combos.heroIdx] ?? 0) > 1.15);
    opts.evalLeaf(played, [new Float32Array(FLOP_COMBOS), r1], 0, out);
    assert.ok(Number.isFinite(out[combos.heroIdx] ?? NaN));
  });
});
