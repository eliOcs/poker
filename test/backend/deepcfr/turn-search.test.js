import { describe, it } from "node:test";
import assert from "node:assert";
import { ALL_CARD_IDS, parseCard } from "../../../src/backend/deepcfr/cards.js";
import { reconstructStateFromRequest } from "../../../src/backend/deepcfr/request.js";
import {
  TURN_COMBOS,
  estimateTurnEntryRanges,
} from "../../../src/backend/deepcfr/river-ranges.js";
import {
  NUM_ACTIONS,
  computeLegalActions,
} from "../../../src/backend/deepcfr/state.js";
import {
  buildTurnCombos,
  refineTurnProbs,
  selectStratifiedRivers,
} from "../../../src/backend/deepcfr/turn-search.js";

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
    const bp = new Float32Array(NUM_ACTIONS);
    for (const act of legal) bp[act.actionId] = 1 / legal.length;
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
    const pFlushRiver = refineTurnProbs(
      { ...state, board: [b0, b1, b2, b3, flushRiver] },
      legal,
      bp,
    );
    const pBrickRiver = refineTurnProbs(
      { ...state, board: [b0, b1, b2, b3, brickRiver] },
      legal,
      bp,
    );
    assert.ok(pFlushRiver && pBrickRiver);
    assert.deepStrictEqual(pFlushRiver, pBrickRiver);
    let total = 0;
    for (const act of legal) {
      const p = pFlushRiver[act.actionId];
      assert.ok(p !== undefined);
      total += p;
    }
    assert.ok(Math.abs(total - 1) < 1e-5);
  });

  it("weights stratified river runouts to match exact texture stratum deck probabilities", () => {
    /** @type {readonly [import("../../../src/backend/deepcfr/cards.js").CardId, import("../../../src/backend/deepcfr/cards.js").CardId, import("../../../src/backend/deepcfr/cards.js").CardId, import("../../../src/backend/deepcfr/cards.js").CardId]} */
    const board4 = [
      parseCard("Qh"),
      parseCard("Jh"),
      parseCard("9d"),
      parseCard("4c"),
    ];
    const reps = selectStratifiedRivers(board4);
    const boardSet = new Set(board4);
    const seen = new Set();
    const heartSuit = parseCard("Qh") & 3;
    const boardRanks = new Set(board4.map((c) => c >> 2));
    let totalWeight = 0;
    let flushWeight = 0;
    let pairWeight = 0;

    for (const { card, weight } of reps) {
      assert.ok(
        !boardSet.has(card),
        "sampled river must not collide with board",
      );
      assert.ok(!seen.has(card), "sampled rivers must be distinct");
      seen.add(card);
      totalWeight += weight;
      if ((card & 3) === heartSuit) {
        flushWeight += weight;
      } else if (boardRanks.has(card >> 2)) {
        pairWeight += weight;
      }
    }

    assert.ok(Math.abs(totalWeight - 1) < 1e-6);
    assert.ok(
      Math.abs(flushWeight - 11 / 48) < 1e-6,
      `flush stratum weight should match 11/48, got ${flushWeight}`,
    );
    assert.ok(
      Math.abs(pairWeight - 10 / 48) < 1e-6,
      `pairing stratum weight should match 10/48, got ${pairWeight}`,
    );
  });

  it("trims river textures to six runouts when rounding gives each its own", () => {
    const board4 = /** @type {const} */ ([
      parseCard("4d"),
      parseCard("Ad"),
      parseCard("Ah"),
      parseCard("As"),
    ]);

    const reps = selectStratifiedRivers(board4);
    const totalWeight = reps.reduce((sum, { weight }) => sum + weight, 0);

    assert.strictEqual(new Set(reps.map(({ card }) => card)).size, 6);
    assert.ok(Math.abs(totalWeight - 1) < 1e-6);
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
    );
    const [deepOop, deepIp] = estimateTurnEntryRanges(deep, combos, [2, 0]);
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
      const bp = new Float32Array(NUM_ACTIONS);
      for (const act of legal) bp[act.actionId] = 1 / legal.length;
      const refined = refineTurnProbs(state, legal, bp);
      assert.ok(refined);
      const foldAct = legal.find((a) => a.kind === "fold");
      assert.ok(foldAct);
      const foldProb = refined[foldAct.actionId];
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
});
