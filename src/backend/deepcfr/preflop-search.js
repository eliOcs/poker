import {
  DEFAULT_PF_NET,
  PF_CLASSES,
  PF_UNI_MASS,
  evalPreflopCfvLeaf,
  matvecDisjoint,
  precomputePreflopCtx,
} from "./preflop-cfv-net.js";
import { PF_CLASS, RANGE_NUM_CARDS } from "./river-range-features.js";
import { runSubgameDcfr } from "./river-search.js";
import { RIVER_PLAYERS_HU } from "./river-tree.js";
import { NUM_ACTIONS } from "./state.js";
import { at, atF32, atU8 } from "./at.js";

/**
 * @typedef {import("./preflop-cfv-net.js").PreflopCfvNet} PreflopCfvNet
 * @typedef {import("./river-tree.js").DecisionNode} DecisionNode
 * @typedef {import("./river-tree.js").RiverNode} RiverNode
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {{ kind: "fold" } | { kind: "call" } | { kind: "raise", toBb: number }} PfAction
 * @typedef {{ effStackBb: number, bigBlind: number, heroClass: number }} PfInfo
 * @typedef {{ actor: 0 | 1, c0: number, c1: number, raises: number, bbOpt: boolean }} PfCursor
 */

const NEAR_ALL_IN = 0.85;
const PF_MAX_RAISES = 3;
const PF_DCFR_ITERS = 48;
const PF_DCFR_WARMUP = 8;

/** @param {NLHEState} state @returns {PfInfo | undefined} */
export function identifyPreflopSubgame(state) {
  if (
    state.street !== 0 ||
    state.phase.kind !== "active" ||
    state.history.length > 0
  ) {
    return undefined;
  }
  /** @type {SeatIndex[]} */
  const dealt = [];
  for (let s = 0; s < state.initialStacks.length; s += 1) {
    if (at(state.initialStacks, s) > 0)
      dealt.push(/** @type {SeatIndex} */ (s));
  }
  if (dealt.length !== 2) return undefined;
  const bbSeat = at(dealt, 0) === state.sbSeat ? at(dealt, 1) : at(dealt, 0);
  const effStackBb =
    Math.min(state.initialStacks[bbSeat], state.initialStacks[state.sbSeat]) /
    state.bigBlind;
  if (!(effStackBb > 1)) return undefined;
  const [h0, h1] = state.hole[state.phase.actingSeat];
  return {
    effStackBb,
    bigBlind: state.bigBlind,
    heroClass: atU8(PF_CLASS, h0 * RANGE_NUM_CARDS + h1),
  };
}

/** @param {PfAction[]} list @param {number} toBb @param {number} st */
function pushRaise(list, toBb, st) {
  const c = Math.min(toBb, st);
  if (!list.some((a) => a.kind === "raise" && Math.abs(a.toBb - c) < 0.05)) {
    list.push({ kind: "raise", toBb: c });
  }
}

/** @param {PfCursor} cur @param {number} st @returns {PfAction[]} */
function defaultPfActions(cur, st) {
  const near = NEAR_ALL_IN * st;
  /** @type {PfAction[]} */
  const out = cur.bbOpt
    ? [{ kind: "call" }]
    : [{ kind: "fold" }, { kind: "call" }];
  const cOpp = cur.actor === 0 ? cur.c1 : cur.c0;
  if (cur.bbOpt) {
    if (3.5 < near) out.push({ kind: "raise", toBb: 3.5 });
    pushRaise(out, st, st);
  } else if (cur.raises < PF_MAX_RAISES && cOpp < st) {
    if (cOpp * 3 < near) out.push({ kind: "raise", toBb: cOpp * 3 });
    pushRaise(out, st, st);
  }
  return out;
}

/** @param {PfInfo} info @param {LegalAction[]} rootLegal @returns {DecisionNode} */
function buildRootPreflopTree(info, rootLegal) {
  /** @param {PfCursor} cur @param {PfAction} act @returns {RiverNode} */
  const step = (cur, act) => {
    const opp = /** @type {0 | 1} */ (cur.actor === 0 ? 1 : 0);
    if (act.kind === "fold") {
      return {
        kind: "fold",
        arity: 2,
        winner: opp,
        contribs: [cur.c0, cur.c1],
      };
    }
    if (act.kind === "raise") {
      return build({
        actor: opp,
        c0: cur.actor === 0 ? act.toBb : cur.c0,
        c1: cur.actor === 1 ? act.toBb : cur.c1,
        raises: act.toBb >= info.effStackBb ? PF_MAX_RAISES : cur.raises + 1,
        bbOpt: false,
      });
    }
    if (cur.raises === 0 && !cur.bbOpt) {
      return build({ actor: 0, c0: 1, c1: 1, raises: 0, bbOpt: true });
    }
    const c = cur.actor === 0 ? cur.c1 : cur.c0;
    return {
      kind: "showdown",
      arity: 2,
      contribs: [c, c],
      effRemRatio: Math.max(info.effStackBb - c, 0) / (2 * c),
    };
  };

  /** @param {PfCursor} cur @param {PfAction[]} [override] @returns {DecisionNode} */
  function build(cur, override) {
    const acts = override ?? defaultPfActions(cur, info.effStackBb);
    const children = /** @type {[RiverNode, ...RiverNode[]]} */ (
      acts.map((act) => step(cur, act))
    );
    return {
      kind: "decision",
      player: cur.actor,
      children,
      regrets: new Float32Array(children.length * PF_CLASSES),
      stratSum: new Float32Array(children.length * PF_CLASSES),
      isTarget: override !== undefined,
    };
  }

  const rootActs = rootLegal.map(
    (a) =>
      /** @type {PfAction} */ (
        a.kind === "fold"
          ? { kind: "fold" }
          : a.kind === "checkCall"
            ? { kind: "call" }
            : {
                kind: "raise",
                toBb: Math.min(a.raiseTo / info.bigBlind, info.effStackBb),
              }
      ),
  );
  return build({ actor: 1, c0: 1, c1: 0.5, raises: 0, bbOpt: false }, rootActs);
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {PreflopCfvNet} [net] @returns {Float32Array | undefined} */
export function refinePreflopProbs(state, legal, net = DEFAULT_PF_NET) {
  const info = identifyPreflopSubgame(state);
  if (!info) return undefined;
  const root = buildRootPreflopTree(info, legal);
  /** @type {Map<number, Float32Array>} */
  const ctxCache = new Map();
  runSubgameDcfr(root, [PF_UNI_MASS.slice(), PF_UNI_MASS.slice()], PF_CLASSES, {
    iters: PF_DCFR_ITERS,
    warmup: PF_DCFR_WARMUP,
    players: RIVER_PLAYERS_HU,
    evalLeaf: (node, r, p, out) => {
      const huP = /** @type {0 | 1} */ (p);
      if (node.kind === "fold") {
        matvecDisjoint(out, r[huP === 0 ? 1 : 0]);
        const st = node.winner === 0 ? node.contribs[1] : node.contribs[0];
        const sc = node.winner === huP ? st : -st;
        for (let i = 0; i < PF_CLASSES; i += 1) out[i] = atF32(out, i) * sc;
        return;
      }
      const sd = /** @type {Extract<typeof node, { arity: 2 }>} */ (node);
      const ck = Math.round(sd.effRemRatio * 1e4);
      let ctxProj = ctxCache.get(ck);
      if (!ctxProj) {
        ctxProj = precomputePreflopCtx(sd.effRemRatio, net);
        ctxCache.set(ck, ctxProj);
      }
      evalPreflopCfvLeaf(
        out,
        r[0],
        r[1],
        huP,
        2 * sd.contribs[0],
        ctxProj,
        net,
      );
    },
  });
  const out = new Float32Array(NUM_ACTIONS);
  let sum = 0;
  for (let a = 0; a < legal.length; a += 1)
    sum += atF32(root.stratSum, a * PF_CLASSES + info.heroClass);
  for (let a = 0; a < legal.length; a += 1) {
    out[at(legal, a).actionId] =
      atF32(root.stratSum, a * PF_CLASSES + info.heroClass) / sum;
  }
  return out;
}
