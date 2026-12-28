import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { atCard, atF32 } from "../../../src/backend/deepcfr/at.js";
import { parseCard } from "../../../src/backend/deepcfr/cards.js";
import { TURN_COMBOS } from "../../../src/backend/deepcfr/river-ranges.js";
import {
  DEFAULT_TURN_NET,
  TURN_CLUSTERS,
  buildTurnBoardClusters,
  evalTurnCfvLeaf,
  loadTurnCfvNet,
  precomputeLeafCtx,
} from "../../../src/backend/deepcfr/turn-cfv-net.js";
import { buildTurnCombos } from "../../../src/backend/deepcfr/turn-search.js";
import { cfvDcfrOptions } from "../../../src/backend/deepcfr/cfv-search.js";
import {
  buildFlopBoardClusters,
  buildFlopCombos,
} from "../../../src/backend/deepcfr/flop-search.js";
import { comboNetBytes, loadComboNet } from "./combo-cfv-net.js";

/** @typedef {import("../../../src/backend/deepcfr/cards.js").CardId} CardId */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepcfr-turn-cfv-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
/** @param {string} s @returns {readonly [CardId, CardId, CardId, CardId]} */
const board = (s) => {
  const [a = "2c", b = "2d", c = "2h", d = "2s"] = s.split(" ");
  return [parseCard(a), parseCard(b), parseCard(c), parseCard(d)];
};
/** @param {string} name @param {Buffer} buf */
const writeTmp = (name, buf) => {
  const fp = path.join(dir, name);
  fs.writeFileSync(fp, buf);
  return fp;
};
/** @param {string} name @param {number} h @param {number} size @param {number} [w0] */
const makeBin = (name, h, size, w0) => {
  const buf = Buffer.alloc(size);
  buf.write("TCFV01\0\0", 0, "ascii");
  buf.writeUInt32LE(h, 8);
  if (w0 !== undefined) buf.writeFloatLE(w0, 12);
  return writeTmp(name, buf);
};
/** @param {{ c0: CardId[], c1: CardId[] }} combos @param {string} x @param {string} y */
const pairIndex = (combos, x, y) => {
  const [lo, hi] = [parseCard(x), parseCard(y)].sort((u, v) => u - v);
  return combos.c0.findIndex((a, i) => a === lo && combos.c1[i] === hi);
};
/** @param {Float32Array} r0 @param {Float32Array} r1 @param {{ c0: CardId[], c1: CardId[] }} combos */
function exactJointMass(r0, r1, combos) {
  const cs = new Float64Array(52);
  let tot = 0;
  for (let j = 0; j < TURN_COMBOS; j += 1) {
    const x = atF32(r1, j);
    tot += x;
    cs[atCard(combos.c0, j)] = (cs[atCard(combos.c0, j)] ?? 0) + x;
    cs[atCard(combos.c1, j)] = (cs[atCard(combos.c1, j)] ?? 0) + x;
  }
  let joint = 0;
  for (let i = 0; i < TURN_COMBOS; i += 1) {
    const vo =
      tot -
      (cs[atCard(combos.c0, i)] ?? 0) -
      (cs[atCard(combos.c1, i)] ?? 0) +
      atF32(r1, i);
    joint += atF32(r0, i) * vo;
  }
  return joint;
}

describe("Node Turn-End CFV neural leaf evaluator", () => {
  it("validates Turn CFV binary headers, hidden_dim, byte length, and weight bounds", () => {
    /** @param {string} fp @param {RegExp} re */
    const badLoad = (fp, re) => assert.throws(() => loadTurnCfvNet(fp), re);
    badLoad(writeTmp("s.bin", Buffer.alloc(4)), /header/);
    badLoad(writeTmp("m.bin", Buffer.from("BADMAGIC0000")), /header/);
    for (const h of [4, 2048])
      badLoad(makeBin(`h${h}.bin`, h, 12), /hidden_dim/);
    badLoad(makeBin("t.bin", 8, 20), /size/);
    const nFloats = 8 * (12 + 1 + 256 + 18) + 128;
    badLoad(makeBin("w.bin", 8, 12 + nFloats * 4, 2000), /out of range/);
    assert.throws(() => precomputeLeafCtx(new Float32Array(8), -1), /SPR/);
  });

  it("maps concrete turn hands and board textures to exact 64-cluster IDs", () => {
    const b1 = board("Ah 8h 3h 2c");
    const c1 = buildTurnCombos(b1, [parseCard("Kh"), parseCard("Jh")]);
    const { boardFeats, clusters } = buildTurnBoardClusters(b1, c1);
    assert.strictEqual(boardFeats[0], 0.75);
    assert.strictEqual(boardFeats[7], 1);
    assert.ok((boardFeats[6] ?? 0) > 0);
    const cl = (/** @type {string} */ x, /** @type {string} */ y) =>
      clusters[pairIndex(c1, x, y)] ?? -1;
    assert.strictEqual(cl("Kh", "Jh") & 3, 0);
    assert.ok(cl("Kh", "Jh") >> 2 >= 14);
    assert.strictEqual(cl("Kh", "9d") & 3, 3);
    assert.strictEqual(cl("7h", "9d") & 3, 2);
    assert.strictEqual(cl("5c", "9d") & 3, 1);
    assert.strictEqual(cl("9d", "6c") & 3, 0);
    assert.ok(cl("9d", "6c") >> 2 <= 4);

    const b2 = board("9s 9d 5s 5d");
    const c2 = buildTurnCombos(b2, [parseCard("As"), parseCard("Ks")]);
    const r2 = buildTurnBoardClusters(b2, c2);
    assert.strictEqual(r2.boardFeats[1], 1);
    assert.strictEqual(r2.boardFeats[3], 1);
    assert.strictEqual(r2.boardFeats[7], 0);
    assert.ok(r2.clusters.every((c) => c < TURN_CLUSTERS));
  });

  const dry = board("As Kh 9d 4c");
  const combos = buildTurnCombos(dry, [parseCard("Ad"), parseCard("Ac")]);
  const {
    boardFeats: dryFeats,
    clusters,
    comboEmb,
  } = buildTurnBoardClusters(dry, combos);
  const ctx = precomputeLeafCtx(dryFeats, 2.0);

  it("preserves exact constant-sum payoffs and zero-reach safety", () => {
    const r0 = new Float32Array(TURN_COMBOS);
    const r1 = new Float32Array(TURN_COMBOS);
    for (let i = 0; i < TURN_COMBOS; i += 1) {
      if (i % 3 === 0) r0[i] = 0.002;
      if (i % 5 === 0) r1[i] = 0.003;
    }
    const ev0 = new Float32Array(TURN_COMBOS);
    const ev1 = new Float32Array(TURN_COMBOS);
    evalTurnCfvLeaf(
      ev0,
      [r0, r1],
      0,
      0.5,
      ctx,
      clusters,
      combos,
      DEFAULT_TURN_NET,
      comboEmb,
    );
    evalTurnCfvLeaf(
      ev1,
      [r0, r1],
      1,
      0.5,
      ctx,
      clusters,
      combos,
      DEFAULT_TURN_NET,
      comboEmb,
    );
    let sum = 0;
    for (let i = 0; i < TURN_COMBOS; i += 1) {
      sum += atF32(r0, i) * atF32(ev0, i) + atF32(r1, i) * atF32(ev1, i);
    }
    const joint = exactJointMass(r0, r1, combos);
    assert.ok(Math.abs(sum - joint) / joint < 1e-5);

    const empty = new Float32Array(TURN_COMBOS);
    const single = new Float32Array(TURN_COMBOS);
    single[0] = 1;
    for (const [p, a, b2, zero] of /** @type {const} */ ([
      [0, r0, empty, true],
      [0, empty, r1, false],
      [1, empty, r1, true],
      [1, r0, empty, false],
    ])) {
      evalTurnCfvLeaf(
        ev0,
        [a, b2],
        p,
        0,
        ctx,
        clusters,
        combos,
        DEFAULT_TURN_NET,
        comboEmb,
      );
      assert.ok(ev0.every(zero ? (v) => v === 0 : Number.isFinite));
    }
    evalTurnCfvLeaf(
      ev0,
      [single, single],
      0,
      0,
      ctx,
      clusters,
      combos,
      DEFAULT_TURN_NET,
      comboEmb,
    );
    assert.strictEqual(ev0[0], 0);

    // Exercise v1 cluster-only leaf evaluation (joint > 0, joint === 0, both players).
    const v1Net = { ...DEFAULT_TURN_NET, embDim: 0 };
    assert.strictEqual(
      buildTurnBoardClusters(dry, combos, v1Net).comboEmb.length,
      0,
    );
    evalTurnCfvLeaf(ev0, [r0, r1], 0, 0.5, ctx, clusters, combos, v1Net);
    evalTurnCfvLeaf(ev1, [r0, r1], 1, 0.5, ctx, clusters, combos, v1Net);
    let v1Sum = 0;
    for (let i = 0; i < TURN_COMBOS; i += 1) {
      v1Sum += atF32(r0, i) * atF32(ev0, i) + atF32(r1, i) * atF32(ev1, i);
    }
    assert.ok(Math.abs(v1Sum - joint) / joint < 1e-5);
    evalTurnCfvLeaf(ev0, [single, single], 0, 0, ctx, clusters, combos, v1Net);
    assert.strictEqual(ev0[0], 0);
  });

  it("extracts continuation value above showdown for a polarized range vs a capped range", () => {
    const ev0 = new Float32Array(TURN_COMBOS);
    const rPol = new Float32Array(TURN_COMBOS);
    const rCap = new Float32Array(TURN_COMBOS);
    for (let i = 0; i < TURN_COMBOS; i += 1) {
      const bin = (clusters[i] ?? 0) >> 2;
      if (bin >= 14 || bin <= 1) rPol[i] = 1;
      if (bin >= 6 && bin <= 11) rCap[i] = 1;
    }
    evalTurnCfvLeaf(
      ev0,
      [rPol, rCap],
      0,
      0,
      ctx,
      clusters,
      combos,
      DEFAULT_TURN_NET,
      comboEmb,
    );
    const nuts = pairIndex(combos, "Ad", "Ac");
    const oneNuts = new Float32Array(TURN_COMBOS);
    oneNuts[nuts] = 1;
    assert.ok(atF32(ev0, nuts) / exactJointMass(oneNuts, rCap, combos) > 1.15);
    assert.ok(atF32(ev0, pairIndex(combos, "7d", "6c")) > 0);
  });

  /** @param {number} step @param {number} mod @param {number} count */
  const range = (step, mod, count) =>
    Float32Array.from({ length: count }, (_, i) => ((i * step) % mod) / mod);
  const turnNet = loadComboNet("TCFV");
  const flopNet = loadComboNet("FCFV");
  const [b0, b1, b2] = board("7h 7d 5h 5d");
  const flopCombos = buildFlopCombos([b0, b1, b2], [0, 1]);
  const turnCombos = buildTurnCombos(board("Ah 8h 3h 2c"), [0, 1]);
  const spots = {
    turn: {
      net: turnNet,
      combos: turnCombos,
      ...buildTurnBoardClusters(board("Ah 8h 3h 2c"), turnCombos, turnNet),
    },
    flop: {
      net: flopNet,
      combos: flopCombos,
      ...buildFlopBoardClusters([b0, b1, b2], flopCombos, flopNet),
    },
  };
  /** @param {(typeof spots)["turn" | "flop"]} spot @param {readonly [Float32Array, Float32Array]} reaches @param {0 | 1} p */
  const evalSpot = (spot, reaches, p) => {
    const out = new Float32Array(spot.combos.count);
    /** @type {import("../../../src/backend/deepcfr/river-tree.js").ShowdownNode} */
    const node = {
      kind: "showdown",
      arity: 2,
      contribs: [0.5, 0.5],
      effRemRatio: 4,
    };
    cfvDcfrOptions(spot, spot.net).evalLeaf(node, reaches, p, out);
    return out;
  };

  it("matches the per-combo values Python computes for the same v2 nets", () => {
    /** @type {{ combos: number[], turn: number[][], flop: number[][] }} */
    const parity = JSON.parse(
      fs.readFileSync(
        new URL("combo-cfv-parity.json", import.meta.url),
        "utf8",
      ),
    );
    for (const street of /** @type {const} */ (["turn", "flop"])) {
      const spot = spots[street];
      const n = spot.combos.count;
      const [r0, r1] = [range(37, 101, n), range(53, 97, n)];
      const none = new Float32Array(n);
      const values = [
        evalSpot(spot, [r0, r1], 0),
        evalSpot(spot, [r0, r1], 1),
        evalSpot(spot, [none, r1], 0),
        evalSpot(spot, [r0, none], 1),
      ].map((ev) => parity.combos.map((i) => atF32(ev, i)));
      values.flat().forEach((v, i) => {
        const want = parity[street].flat()[i] ?? NaN;
        assert.ok(Math.abs(v - want) < 1e-3, `${street} ${i}: ${v} vs ${want}`);
      });
    }
  });

  it("keeps blocked-out per-combo leaves at zero and rejects malformed v2 nets", () => {
    const one = new Float32Array(TURN_COMBOS);
    one[0] = 1;
    assert.strictEqual(evalSpot(spots.turn, [one, one], 0)[0], 0);

    const good = comboNetBytes("TCFV");
    const noEmb = Buffer.from(good);
    noEmb.writeUInt32LE(0, 12);
    for (const [bytes, re] of /** @type {const} */ ([
      [good.subarray(0, 16), /header/],
      [noEmb, /combo head/],
      [good.subarray(0, -4), /size/],
      [comboNetBytes("FCFV"), /header/],
    ])) {
      assert.throws(() => loadComboNet("TCFV", bytes), re);
    }
  });
});
