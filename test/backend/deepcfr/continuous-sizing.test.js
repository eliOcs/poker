import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMatrix } from "../../../src/backend/deepcfr/matrix.js";
import { injectContinuousBet } from "../../../src/backend/deepcfr/continuous-sizing.js";
import {
  buildFlopBoardClusters,
  buildFlopCombos,
} from "../../../src/backend/deepcfr/flop-search.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  estimateFlopEntryRanges,
  estimateTurnEntryRanges,
} from "../../../src/backend/deepcfr/river-ranges.js";
import {
  identifyFlopSubgame,
  identifyTurnSubgame,
} from "../../../src/backend/deepcfr/river-tree.js";
import { computeLegalActions } from "../../../src/backend/deepcfr/state.js";
import {
  DEFAULT_TURN_NET,
  buildTurnBoardClusters,
  loadTurnCfvNet,
} from "../../../src/backend/deepcfr/turn-cfv-net.js";
import { buildTurnCombos } from "../../../src/backend/deepcfr/turn-search.js";
import { loadComboNet } from "./combo-cfv-net.js";

const F = { type: "fold" };
const C = { type: "call" };
const ANY_HAND = /** @type {const} */ ([
  new Float32Array(169).fill(1),
  new Float32Array(169).fill(1),
]);
const HU = [20000, 20000, 0, 0, 0, 0];
const FLOP_NET = loadTurnCfvNet(
  fileURLToPath(
    new URL("../../../src/backend/deepcfr/flop-cfv-net.bin", import.meta.url),
  ),
  Buffer.from("FCFV01\0\0", "ascii"),
);

/** @param {Record<string, unknown>} req */
function prepTurn(req, net = DEFAULT_TURN_NET) {
  const { state } = reconstructStateFromRequest(req);
  const legal = computeLegalActions(state);
  const info = identifyTurnSubgame(state);
  assert.ok(info);
  const b4 = /** @type {const} */ ([
    state.board[0],
    state.board[1],
    state.board[2],
    state.board[3],
  ]);
  const combos = buildTurnCombos(b4, state.hole[info.actingSeat]);
  const reaches = estimateTurnEntryRanges(state, combos, info.seats, ANY_HAND);
  const board = buildTurnBoardClusters(b4, combos, net);
  return { state, info, legal, reaches, combos, ...board };
}

/** @param {Record<string, unknown>} req */
function prepFlop(req) {
  const { state } = reconstructStateFromRequest(req);
  const legal = computeLegalActions(state);
  const info = identifyFlopSubgame(state);
  assert.ok(info);
  const b3 = /** @type {const} */ ([
    state.board[0],
    state.board[1],
    state.board[2],
  ]);
  const combos = buildFlopCombos(b3, state.hole[info.actingSeat]);
  const reaches = estimateFlopEntryRanges(state, combos, info.seats, ANY_HAND);
  const board = buildFlopBoardClusters(b3, combos);
  return { state, info, legal, reaches, combos, ...board };
}

/** @param {ReturnType<typeof prepTurn> | ReturnType<typeof prepFlop>} ctx @param {typeof DEFAULT_TURN_NET} net @param {typeof ctx.legal} [legal] @param {typeof ctx.reaches} [reaches] */
const run = (ctx, net, legal = ctx.legal, reaches = ctx.reaches) =>
  injectContinuousBet(
    ctx.state,
    ctx.info,
    legal,
    reaches,
    ctx.boardFeats,
    ctx.clusters,
    ctx.combos,
    net,
    ctx.comboEmb,
  );

describe("Node live continuous bet-size injection", () => {
  it("injects an optimized continuous raise into the free action slot on checked-to turn and flop spots", () => {
    const tIp = prepTurn({
      id: 501,
      button: 0,
      stacks: HU,
      seat: 0,
      hole: ["As", "Ad"],
      board: ["Ah", "Kh", "7c", "2d"],
      actions: [{ type: "raise", to: 250 }, C, C, C, C],
    });
    const augTurn = run(tIp, DEFAULT_TURN_NET);
    const injT = augTurn.find((a) => a.actionId === 2);
    assert.ok(injT && injT.kind === "raise");
    assert.ok(
      injT.raiseTo >= tIp.state.bigBlind && injT.raiseTo < 0.85 * 19750,
    );
    assert.ok(
      tIp.legal.every((a) => a.kind !== "raise" || a.raiseTo !== injT.raiseTo),
    );
    // Re-running when the optimized target is already in legal deduplicates cleanly.
    assert.strictEqual(run(tIp, DEFAULT_TURN_NET, augTurn), augTurn);

    // Monotone broadway flop IP injects an optimized continuous c-bet into free slot 3.
    const fMono = prepFlop({
      id: 502,
      button: 0,
      stacks: HU,
      seat: 0,
      hole: ["As", "Ad"],
      board: ["Ah", "Kh", "Qh"],
      actions: [{ type: "raise", to: 250 }, C, C],
    });
    const augMono = run(fMono, FLOP_NET);
    const injF = augMono.find((a) => a.actionId === 3);
    assert.ok(
      injF &&
        injF.kind === "raise" &&
        injF.raiseTo >= fMono.state.bigBlind &&
        injF.raiseTo < 0.85 * 19750,
    );
    assert.ok(
      fMono.legal.every(
        (a) => a.kind !== "raise" || a.raiseTo !== injF.raiseTo,
      ),
    );

    // OOP flop (heroPlayer=0) and wet connected flop (7s 6s 5d) exercise both golden-section directions.
    for (const req of [
      {
        id: 503,
        button: 0,
        stacks: HU,
        seat: 1,
        hole: ["As", "Kd"],
        board: ["Kh", "9s", "4d"],
        actions: [{ type: "raise", to: 250 }, C],
      },
      {
        id: 504,
        button: 0,
        stacks: HU,
        seat: 0,
        hole: ["As", "Ad"],
        board: ["7s", "6s", "5d"],
        actions: [{ type: "raise", to: 250 }, C, C],
      },
    ]) {
      const f = prepFlop(req);
      const aug = run(f, FLOP_NET);
      assert.ok(
        aug.length === f.legal.length || aug.some((a) => a.actionId === 3),
      );
    }
  });

  it("sizes bets with the per-combo head of a v2 net for either player", () => {
    const net = loadComboNet("TCFV");
    const clusterOnly = {
      ...net,
      comboHead: {
        weights: createMatrix(
          new Float32Array(0),
          net.comboHead.weights.rows,
          net.comboHead.weights.cols,
        ),
        bias: net.comboHead.bias.map(() => 0),
      },
    };
    const v1Net = { ...clusterOnly, embDim: 0 };
    for (const [seat, checks] of /** @type {const} */ ([
      [0, [C, C, C, C]],
      [1, [C, C, C]],
    ])) {
      const spot = prepTurn(
        {
          id: 508,
          button: 0,
          stacks: HU,
          seat,
          hole: ["As", "Ad"],
          board: ["Ah", "Kh", "7c", "2d"],
          actions: [{ type: "raise", to: 250 }, ...checks],
        },
        net,
      );
      assert.strictEqual(run(spot, v1Net, []).length, 1);
      const oneHand = new Float32Array(spot.combos.count);
      oneHand[spot.combos.heroIdx] = 1;
      const [r0, r1] = spot.reaches;
      const known = /** @type {const} */ (
        spot.info.seats[0] === seat ? [oneHand, r1] : [r0, oneHand]
      );
      // A single known hand blocks some villain combos completely.
      for (const reaches of [spot.reaches, known]) {
        const [full, base] = [net, clusterOnly].map((n) =>
          run(spot, n, [], reaches).map((a) => a.kind === "raise" && a.raiseTo),
        );
        assert.ok(full?.[0] && base?.[0]);
        assert.notDeepStrictEqual(full, base);
      }
    }
  });

  it("skips continuous bet injection when facing a bet, short-stacked, or with zero reach mass", () => {
    const facing = prepTurn({
      id: 505,
      button: 0,
      stacks: [10000, 10000, 10000, 10000, 10000, 10000],
      seat: 0,
      hole: ["As", "Qs"],
      board: ["Ks", "9s", "4d", "2c"],
      actions: [
        F,
        F,
        F,
        { type: "raise", to: 250 },
        F,
        C,
        C,
        C,
        { type: "raise", to: 500 },
      ],
    });
    assert.strictEqual(run(facing, DEFAULT_TURN_NET), facing.legal);

    const shallow = prepTurn({
      id: 506,
      button: 0,
      stacks: [350, 350, 0, 0, 0, 0],
      seat: 1,
      hole: ["As", "Ad"],
      board: ["Ah", "Kh", "7c", "2d"],
      actions: [{ type: "raise", to: 250 }, C, C, C],
    });
    assert.strictEqual(run(shallow, DEFAULT_TURN_NET), shallow.legal);

    const deep = prepTurn({
      id: 507,
      button: 0,
      stacks: HU,
      seat: 1,
      hole: ["As", "Ad"],
      board: ["Ah", "Kh", "7c", "2d"],
      actions: [{ type: "raise", to: 250 }, C, C, C],
    });
    const zero = new Float32Array(deep.combos.count);
    const unit = new Float32Array(deep.combos.count).fill(1);
    for (const r of [
      /** @type {const} */ ([zero, unit]),
      /** @type {const} */ ([unit, zero]),
    ]) {
      assert.strictEqual(
        run(deep, DEFAULT_TURN_NET, deep.legal, r),
        deep.legal,
      );
    }
  });
});
