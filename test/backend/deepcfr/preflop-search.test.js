import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { atF32 } from "../../../src/backend/deepcfr/at.js";
import { parseCard } from "../../../src/backend/deepcfr/cards.js";
import {
  DEFAULT_PF_NET,
  PF_UNI_MASS,
  PREFLOP_DISJOINT,
  evalPreflopCfvLeaf,
  loadPreflopCfvNet,
  precomputePreflopCtx,
} from "../../../src/backend/deepcfr/preflop-cfv-net.js";
import {
  identifyPreflopSubgame,
  refinePreflopProbs,
} from "../../../src/backend/deepcfr/preflop-search.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  PF_CLASS,
  RANGE_NUM_CARDS,
} from "../../../src/backend/deepcfr/river-range-features.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";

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

describe("Node Deep CFR heads-up preflop root search", () => {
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

  it("refines 200 BB HU SB opens via DCFR+", () => {
    const sbAA = mk(0, 0, ["As", "Ad"], []);
    const pAA = refinePreflopProbs(sbAA.state, sbAA.legal);
    assert.notStrictEqual(pAA, undefined);
    const sumAA = Array.from(pAA ?? []).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sumAA - 1) < 1e-5);
    assert.ok(atF32(pAA ?? new Float32Array(1), 0) < 0.01);
    assert.ok(
      atF32(pAA ?? new Float32Array(6), 2) +
        atF32(pAA ?? new Float32Array(6), 5) >
        0.5,
    );
    const sb72 = mk(1, 1, ["7c", "2d"], []);
    const p72 = refinePreflopProbs(sb72.state, sb72.legal);
    assert.notStrictEqual(p72, undefined);
    const sum72 = Array.from(p72 ?? []).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum72 - 1) < 1e-5);
    assert.ok(
      atF32(p72 ?? new Float32Array(2), 0) +
        atF32(p72 ?? new Float32Array(2), 1) >
        0.7,
    );
  });

  it("falls back to blueprint on non-root, postflop, terminal, 6-max, or <=1 BB stacks", () => {
    const sbAA = mk(0, 0, ["As", "Ad"], []);
    const sixMax = mk(
      0,
      3,
      ["As", "Ad"],
      [],
      [10000, 10000, 10000, 10000, 10000, 10000],
    );
    for (const s of [
      mk(1, 0, ["Ah", "Ks"], [{ type: "raise", to: 220 }]).state,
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
  });
});
