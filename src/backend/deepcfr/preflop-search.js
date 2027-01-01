import {
  DEFAULT_PF_NET,
  PF_CLASSES,
  PF_UNI_MASS,
  evalPreflopCfvLeaf,
  matvecDisjoint,
  precomputePreflopCtx,
} from "./preflop-cfv-net.js";
import { priceFlop } from "./preflop-prizes.js";
import { PF_CLASS, RANGE_NUM_CARDS } from "./river-range-features.js";
import {
  knownActionWeight,
  observedActionProb,
  runSubgameDcfr,
  temperedActionWeight,
} from "./river-search.js";
import { RIVER_PLAYERS_HU } from "./river-tree.js";
import { lookupRingCache, storeRingCache } from "./ring-cache.js";
import { NUM_ACTIONS } from "./state.js";
import { at, atF32, atU8 } from "./at.js";

/**
 * @typedef {import("./preflop-cfv-net.js").PreflopCfvNet} PreflopCfvNet
 * @typedef {import("./river-tree.js").DecisionNode} DecisionNode
 * @typedef {Extract<import("./river-tree.js").FoldNode, { arity: 2 }>} FoldOfTwo
 * @typedef {import("./river-tree.js").PathStep} PathStep
 * @typedef {import("./river-tree.js").RiverNode} RiverNode
 * @typedef {import("./state.js").ActionRecord} ActionRecord
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {{ kind: "fold" } | { kind: "call" } | { kind: "raise", toBb: number }} PfAction
 * @typedef {{ kind: "call" } | { kind: "raise", toBb: number }} PfObsAction
 * @typedef {{ key: string, root: PfCursor, deadBb: number, ranges: readonly [Float32Array, Float32Array], prizes: import("./preflop-prizes.js").Prizes | undefined }} PfStart - What two players begin to solve from. The second player acts last after the flop. Without prizes they play for chips.
 * @typedef {{ start: PfStart, effStackBb: number, history: PfObsAction[] }} PfLine
 * @typedef {PfLine & { bigBlind: number, heroClass: number }} PfInfo
 * @typedef {{ actor: 0 | 1, c0: number, c1: number, raises: number, bbOpt: boolean, histIdx: number }} PfCursor
 * @typedef {{ key: string, stratSum: Float32Array, regrets: Float32Array }} PfCacheEntry
 * @typedef {{ key: string, ranges: readonly [Float32Array, Float32Array] }} PfLeafCacheEntry
 * @typedef {{ key: string, root: DecisionNode, nodeActs: Map<RiverNode, PfAction[]>, solved: boolean }} PfTreeCacheEntry
 */

const NEAR_ALL_IN = 0.85;
const PF_MAX_RAISES = 4;
const PF_MAX_UNRAISED_JAM_BB = 30;
const PF_DCFR_ITERS = 256;
const PF_DCFR_WARMUP = 64;

/** @type {PfStart} */
const HU_START = {
  key: "",
  root: { actor: 1, c0: 1, c1: 0.5, raises: 0, bbOpt: false, histIdx: 0 },
  deadBb: 0,
  ranges: [PF_UNI_MASS, PF_UNI_MASS],
  prizes: undefined,
};

/** @type {WeakMap<PreflopCfvNet, { ring: Array<PfCacheEntry | undefined>, cursor: number }>} */
const PF_CACHE = new WeakMap();
/** @type {WeakMap<PreflopCfvNet, { ring: Array<PfLeafCacheEntry | undefined>, cursor: number }>} */
const PF_LEAF_CACHE = new WeakMap();
/** @type {WeakMap<PreflopCfvNet, { ring: Array<PfTreeCacheEntry | undefined>, cursor: number }>} */
const PF_TREE_CACHE = new WeakMap();

/** @param {NLHEState} state */
function extractHuEffStackBb(state) {
  const { sbSeat, bbSeat, initialStacks } = state;
  if (initialStacks.filter((stack) => stack > 0).length !== 2) return undefined;
  const effStackBb =
    Math.min(initialStacks[bbSeat], initialStacks[sbSeat]) / state.bigBlind;
  return effStackBb > 1 ? effStackBb : undefined;
}

/** @param {ActionRecord[]} records @param {number} bigBlind @param {number} effStackBb @returns {PfObsAction[]} */
export function toPfHistory(records, bigBlind, effStackBb) {
  return records.map(({ action }) =>
    action.kind === "raise"
      ? { kind: "raise", toBb: Math.min(action.to / bigBlind, effStackBb) }
      : { kind: "call" },
  );
}

/** @param {NLHEState} state @param {number} effStackBb @returns {PfLine} */
function headsUpLine({ history, bigBlind }, effStackBb) {
  const preflop = history.filter(({ street }) => street === 0);
  return {
    start: HU_START,
    effStackBb,
    history: toPfHistory(preflop, bigBlind, effStackBb),
  };
}

/** @param {NLHEState} state @returns {PfInfo | undefined} */
export function identifyPreflopSubgame(state) {
  if (state.street !== 0 || state.phase.kind !== "active") return undefined;
  const effStackBb = extractHuEffStackBb(state);
  if (effStackBb === undefined) return undefined;
  const [h0, h1] = state.hole[state.phase.actingSeat];
  return {
    ...headsUpLine(state, effStackBb),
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

/** @param {PfCursor} cur @returns {PfAction[]} */
function passivePfActions(cur) {
  return cur.bbOpt ? [{ kind: "call" }] : [{ kind: "fold" }, { kind: "call" }];
}

/** @param {PfCursor} cur @param {number} cOpp */
function defaultRaiseToBb(cur, cOpp) {
  if (cur.bbOpt) return 3.5;
  return cur.raises === 0 ? 2.5 : cOpp * 3;
}

/** @param {PfCursor} cur @param {number} st @returns {PfAction[]} */
function defaultPfActions(cur, st) {
  const out = passivePfActions(cur);
  const cOpp = cur.actor === 0 ? cur.c1 : cur.c0;
  if (cur.raises >= PF_MAX_RAISES || cOpp >= st) return out;
  const target = defaultRaiseToBb(cur, cOpp);
  if (target < NEAR_ALL_IN * st) out.push({ kind: "raise", toBb: target });
  if (cur.raises > 0 || st <= PF_MAX_UNRAISED_JAM_BB) pushRaise(out, st, st);
  return out;
}

/** @param {PfCursor} cur @param {number} st @param {PfObsAction} obs @returns {PfAction[]} */
function observedPfActions(cur, st, obs) {
  if (obs.kind === "call" || obs.toBb >= NEAR_ALL_IN * st) {
    const out = defaultPfActions(cur, st);
    if (obs.kind === "raise") pushRaise(out, obs.toBb, st);
    return out;
  }
  const out = passivePfActions(cur);
  pushRaise(out, obs.toBb, st);
  pushRaise(out, st, st);
  return out;
}

/** @param {PfAction} a @param {PfAction} obs */
function matchesPfAction(a, obs) {
  if (a.kind === "raise" && obs.kind === "raise") {
    return Math.abs(a.toBb - obs.toBb) < 0.05;
  }
  return a.kind === obs.kind;
}

/** @param {LegalAction[]} legal @param {number} bigBlind @param {number} effStackBb @returns {PfAction[]} */
function legalToPfActions(legal, bigBlind, effStackBb) {
  return legal.map(
    (a) =>
      /** @type {PfAction} */ (
        a.kind === "fold"
          ? { kind: "fold" }
          : a.kind === "checkCall"
            ? { kind: "call" }
            : {
                kind: "raise",
                toBb: Math.min(a.raiseTo / bigBlind, effStackBb),
              }
      ),
  );
}

/** @param {PfLine} line @param {PfAction[]} [targetActs] */
function buildPreflopTree({ start, effStackBb, history }, targetActs) {
  /** @type {DecisionNode | undefined} */
  let targetNode;
  /** @type {PathStep[]} */
  const pathSteps = [];
  /** @type {Map<RiverNode, PfAction[]>} */
  const nodeActs = new Map();

  /** @param {PfCursor} cur @param {PfAction} act @param {number} nextHistIdx @returns {RiverNode} */
  const step = (cur, act, nextHistIdx) => {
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
        raises: act.toBb >= effStackBb ? PF_MAX_RAISES : cur.raises + 1,
        bbOpt: false,
        histIdx: nextHistIdx,
      });
    }
    if (cur.raises === 0 && !cur.bbOpt) {
      return build({
        actor: 0,
        c0: 1,
        c1: 1,
        raises: 0,
        bbOpt: true,
        histIdx: nextHistIdx,
      });
    }
    const c = cur.actor === 0 ? cur.c1 : cur.c0;
    return {
      kind: "showdown",
      arity: 2,
      contribs: [c, c],
      effRemRatio: Math.max(effStackBb - c, 0) / (2 * c + start.deadBb),
    };
  };

  /** @param {PfCursor} cur @returns {DecisionNode} */
  function build(cur) {
    const isTarget = targetActs !== undefined && cur.histIdx === history.length;
    const obs =
      cur.histIdx >= 0 && cur.histIdx < history.length
        ? at(history, cur.histIdx)
        : undefined;
    const acts = isTarget
      ? targetActs
      : obs
        ? observedPfActions(cur, effStackBb, obs)
        : defaultPfActions(cur, effStackBb);
    const matchIdx = obs ? acts.findIndex((a) => matchesPfAction(a, obs)) : -1;
    const children = /** @type {[RiverNode, ...RiverNode[]]} */ (
      acts.map((act, idx) =>
        step(cur, act, idx === matchIdx ? cur.histIdx + 1 : -1),
      )
    );
    /** @type {DecisionNode} */
    const node = {
      kind: "decision",
      player: cur.actor,
      children,
      regrets: new Float32Array(children.length * PF_CLASSES),
      stratSum: new Float32Array(children.length * PF_CLASSES),
      isTarget,
    };
    nodeActs.set(node, acts);
    if (isTarget) targetNode = node;
    if (obs) pathSteps[cur.histIdx] = { node, matchIdx };
    return node;
  }

  const root = build(start.root);
  return {
    root,
    targetNode: /** @type {DecisionNode} */ (targetNode),
    pathSteps,
    nodeActs,
  };
}

/** Chips leave out half of the dead money, so that they sum to zero. @param {PfStart} start @param {0 | 1} winner @param {readonly [number, number]} contribs @param {0 | 1} player */
function wonByFold({ deadBb, prizes }, winner, contribs, player) {
  if (prizes) return prizes(winner, ...contribs)[player];
  const won = contribs[winner === 0 ? 1 : 0] + deadBb / 2;
  return winner === player ? won : -won;
}

/** Turns the chips that every hand wins on the flop into prizes. @param {Float32Array} out @param {Float32Array} rivalReach @param {ReturnType<typeof priceFlop>} price */
function chipsToPrizes(out, rivalReach, { win, lose, pot }) {
  const met = new Float32Array(PF_CLASSES);
  matvecDisjoint(met, rivalReach);
  for (let i = 0; i < PF_CLASSES; i += 1) {
    const mass = atF32(met, i);
    const taken = atF32(out, i) / pot + 0.5 * mass;
    out[i] = lose * mass + (win - lose) * taken;
  }
}

/** @param {DecisionNode} root @param {PfStart} start @param {PreflopCfvNet} net */
function solvePreflopTree(root, start, net) {
  const { ranges, deadBb, prizes } = start;
  /** @type {Map<number, Float32Array>} */
  const ctxCache = new Map();
  runSubgameDcfr(root, [ranges[0].slice(), ranges[1].slice()], PF_CLASSES, {
    iters: PF_DCFR_ITERS,
    warmup: PF_DCFR_WARMUP,
    players: RIVER_PLAYERS_HU,
    evalLeaf: (node, r, p, out) => {
      const huP = /** @type {0 | 1} */ (p);
      if (node.kind === "fold") {
        matvecDisjoint(out, r[huP === 0 ? 1 : 0]);
        const { winner, contribs } = /** @type {FoldOfTwo} */ (node);
        const sc = wonByFold(start, winner, contribs, huP);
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
      const paid = sd.contribs[0];
      const pot = 2 * paid + deadBb;
      evalPreflopCfvLeaf(out, r[0], r[1], huP, pot, ctxProj, net);
      if (!prizes) return;
      const flop = { paid, pot, behind: sd.effRemRatio * pot };
      chipsToPrizes(out, r[huP === 0 ? 1 : 0], priceFlop(prizes, huP, flop));
    },
  });
}

/** @param {PfAction} act */
function encodePfAction(act) {
  if (act.kind === "fold") return "f";
  return act.kind === "call" ? "c" : `r${Math.round(act.toBb * 100)}`;
}

/** @param {PfStart} start @param {number} effStackBb @param {PreflopCfvNet} net @returns {PfTreeCacheEntry} */
function canonicalPreflopTree(start, effStackBb, net) {
  const key = `${start.key}|${Math.round(effStackBb * 100)}`;
  let tree = lookupRingCache(PF_TREE_CACHE, net, key);
  if (!tree) {
    const { root, nodeActs } = buildPreflopTree({
      start,
      effStackBb,
      history: [],
    });
    tree = { key, root, nodeActs, solved: false };
    storeRingCache(PF_TREE_CACHE, net, tree);
  }
  return tree;
}

/** @param {PfTreeCacheEntry} tree @param {PfObsAction[]} history */
function walkPreflopTree({ root, nodeActs }, history) {
  /** @type {PathStep[]} */
  const pathSteps = [];
  /** @type {RiverNode} */
  let reached = root;
  for (const obs of history) {
    // Preflop betting is still open before each observed action.
    const node = /** @type {DecisionNode} */ (reached);
    const acts = /** @type {PfAction[]} */ (nodeActs.get(node));
    const matchIdx = acts.findIndex((a) => matchesPfAction(a, obs));
    if (matchIdx < 0) return undefined;
    pathSteps.push({ node, matchIdx });
    reached = at(node.children, matchIdx);
  }
  return { reached, pathSteps };
}

/** @param {PfLine} line @param {PreflopCfvNet} net @param {PfAction[]} [targetActs] */
function solveCanonicalLine({ start, effStackBb, history }, net, targetActs) {
  const tree = canonicalPreflopTree(start, effStackBb, net);
  const line = walkPreflopTree(tree, history);
  if (!line) return undefined;
  if (targetActs) {
    const acts = /** @type {PfAction[]} */ (tree.nodeActs.get(line.reached));
    const sameActs =
      acts.length === targetActs.length &&
      targetActs.every((act, i) => matchesPfAction(at(acts, i), act));
    if (!sameActs) return undefined;
  }
  if (!tree.solved) {
    solvePreflopTree(tree.root, start, net);
    tree.solved = true;
  }
  return line;
}

/** @param {Float32Array} weights @param {number} heroClass @param {LegalAction[]} legal */
function normalizeHeroWeights(weights, heroClass, legal) {
  let sum = 0;
  for (let a = 0; a < legal.length; a += 1) {
    sum += atF32(weights, a * PF_CLASSES + heroClass);
  }
  if (!(sum > 0)) return undefined;
  const out = new Float32Array(NUM_ACTIONS);
  for (let a = 0; a < legal.length; a += 1) {
    out[at(legal, a).actionId] =
      atF32(weights, a * PF_CLASSES + heroClass) / sum;
  }
  return out;
}

/** @param {PathStep[]} pathSteps @param {0 | 1} viewer - Who knows how it played @returns {readonly [Float32Array, Float32Array]} */
function extractLeafRanges(pathSteps, viewer) {
  const rBb = new Float32Array(PF_CLASSES).fill(1);
  const rSb = new Float32Array(PF_CLASSES).fill(1);
  for (const step of pathSteps) {
    const { player } = step.node;
    const dst = player === 0 ? rBb : rSb;
    const weigh = player === viewer ? knownActionWeight : temperedActionWeight;
    const numActions = step.node.children.length;
    for (let c = 0; c < PF_CLASSES; c += 1) {
      const p = observedActionProb(step, PF_CLASSES, c);
      dst[c] = atF32(dst, c) * weigh(p, numActions);
    }
  }
  return [rBb, rSb];
}

/** @param {PfLine} line @param {PreflopCfvNet} net @param {PfAction[]} [targetActs] */
function solveObservedLine(line, net, targetActs) {
  const tree = buildPreflopTree(line, targetActs);
  solvePreflopTree(tree.root, line.start, net);
  return tree;
}

/** @param {PfLine} line */
function lineKey({ start, effStackBb, history }) {
  return `${start.key}|${Math.round(effStackBb * 100)}|${history.map(encodePfAction).join(",")}`;
}

/** @param {PfLine} line @param {PfAction[]} targetActs @param {PreflopCfvNet} net @returns {PfCacheEntry} */
function solveObservedDecision(line, targetActs, net) {
  const key = `${lineKey(line)}|${targetActs.map(encodePfAction).join(",")}`;
  let solved = lookupRingCache(PF_CACHE, net, key);
  if (!solved) {
    const { targetNode } = solveObservedLine(line, net, targetActs);
    solved = {
      key,
      stratSum: targetNode.stratSum,
      regrets: targetNode.regrets,
    };
    storeRingCache(PF_CACHE, net, solved);
  }
  return solved;
}

/**
 * How the player to act at the end of a line plays any class of hand, or
 * undefined for a class that it never gets there with.
 * @param {PfLine} line @param {LegalAction[]} legal @param {number} bigBlind @param {PreflopCfvNet} [net]
 * @returns {(handClass: number) => Float32Array | undefined}
 */
export function solvePreflopPlay(line, legal, bigBlind, net = DEFAULT_PF_NET) {
  const targetActs = legalToPfActions(legal, bigBlind, line.effStackBb);
  const canonical = solveCanonicalLine(line, net, targetActs);
  const { stratSum, regrets } = canonical
    ? /** @type {DecisionNode} */ (canonical.reached)
    : solveObservedDecision(line, targetActs, net);
  return (handClass) =>
    normalizeHeroWeights(stratSum, handClass, legal) ??
    normalizeHeroWeights(regrets, handClass, legal);
}

/** @param {NLHEState} state @param {LegalAction[]} legal @param {PreflopCfvNet} [net] @returns {Float32Array | undefined} */
export function refinePreflopProbs(state, legal, net = DEFAULT_PF_NET) {
  const info = identifyPreflopSubgame(state);
  if (!info) return undefined;
  return solvePreflopPlay(info, legal, info.bigBlind, net)(info.heroClass);
}

/** @param {NLHEState} state @param {PreflopCfvNet} [net] @returns {readonly [Float32Array, Float32Array] | undefined} */
export function estimateHuPreflopLeafRanges(state, net = DEFAULT_PF_NET) {
  if (state.street === 0 || state.phase.kind !== "active") return undefined;
  const effStackBb = extractHuEffStackBb(state);
  if (effStackBb === undefined) return undefined;
  const line = headsUpLine(state, effStackBb);
  const viewer = state.phase.actingSeat === state.bbSeat ? 0 : 1;
  const key = `${viewer}|${lineKey(line)}`;
  let cached = lookupRingCache(PF_LEAF_CACHE, net, key);
  if (!cached) {
    const { pathSteps } =
      solveCanonicalLine(line, net) ?? solveObservedLine(line, net);
    cached = { key, ranges: extractLeafRanges(pathSteps, viewer) };
    storeRingCache(PF_LEAF_CACHE, net, cached);
  }
  return cached.ranges;
}
