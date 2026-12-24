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
  refineTurnProbs,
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
    );
    const pBrickRiver = refineTurnProbs(
      { ...state, board: [b0, b1, b2, b3, brickRiver] },
      legal,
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
      const refined = refineTurnProbs(state, legal);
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
});
