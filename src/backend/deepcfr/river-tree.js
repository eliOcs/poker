import { RIVER_COMBOS } from "./river-ranges.js";
import {
  NUM_SEATS,
  buildRaiseCandidates,
  canReopenAtBet,
  computeBetTransition,
  filterDistinctRaiseTargets,
  minRaiseToAmount,
  roundHalfEven,
  seatAtOffset,
  seatStack,
} from "./state.js";

/**
 * @typedef {import("../poker/types.js").Cents} Cents
 * @typedef {import("./state.js").ActionRecord} ActionRecord
 * @typedef {import("./state.js").LegalAction} LegalAction
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {0 | 1} RiverPlayer
 * @typedef {readonly [SeatIndex, SeatIndex]} RiverSeats
 * @typedef {readonly [Cents, Cents]} RiverCentsPair
 * @typedef {readonly [number, number]} RiverContribs
 * @typedef {readonly [RiverActionStatus, RiverActionStatus]} RiverStatusPair
 * @typedef {{ kind: "unacted" } | { kind: "acted", atBet: Cents }} RiverActionStatus
 * @typedef {{ kind: "fold" } | { kind: "call" } | { kind: "raise", to: Cents }} TreeAction
 * @typedef {{ kind: "fold", winner: RiverPlayer, contribs: RiverContribs }} FoldNode
 * @typedef {{ kind: "showdown", contribs: RiverContribs }} ShowdownNode
 * @typedef {{ kind: "decision", player: RiverPlayer, children: [RiverNode, ...RiverNode[]], regrets: Float32Array, stratSum: Float32Array, isTarget: boolean }} DecisionNode
 * @typedef {FoldNode | ShowdownNode | DecisionNode} RiverNode
 * @typedef {{ player: RiverPlayer, bets: RiverCentsPair, rems: RiverCentsPair, statuses: RiverStatusPair, lastRaiseSize: Cents, raises: number, histIdx: number }} NodeCursor
 * @typedef {{ actingSeat: SeatIndex, seats: RiverSeats, pot0: Cents, stacks0: RiverCentsPair }} RiverSubgameInfo
 */

/** @type {readonly [0, 1]} */
export const RIVER_PLAYERS = [0, 1];
const MAX_OFF_PATH_RAISES = 2;
const MAX_ON_PATH_RAISES = 4;

/** @template T @param {readonly T[]} arr @param {number} idx @returns {T} */
function itemAt(arr, idx) {
  const val = arr[idx];
  if (val === undefined)
    throw new RangeError(`Array index ${idx} out of bounds`);
  return val;
}

/** @param {number} idx @returns {RiverPlayer} */
function playerAt(idx) {
  return itemAt(RIVER_PLAYERS, idx);
}

/** @param {NLHEState} state @returns {RiverSeats | undefined} */
function findRiverEntrySeats(state) {
  /** @type {Set<SeatIndex>} */
  const foldedPreRiver = new Set();
  for (const rec of state.history) {
    if (rec.street < 3 && rec.action.kind === "fold")
      foldedPreRiver.add(rec.seat);
  }
  /** @type {SeatIndex[]} */
  const entered = [];
  for (let off = 1; off <= NUM_SEATS; off += 1) {
    const seat = seatAtOffset(state.button + off);
    if (state.initialStacks[seat] > 0 && !foldedPreRiver.has(seat)) {
      entered.push(seat);
    }
  }
  if (entered.length < 2) {
    throw new Error(
      `Expected >= 2 seats entering river, got ${entered.length}`,
    );
  }
  if (entered.length === 2) return [itemAt(entered, 0), itemAt(entered, 1)];
  return undefined;
}

/** @param {NLHEState} state @returns {RiverSubgameInfo | undefined} */
export function identifyRiverSubgame(state) {
  if (state.street !== 3 || state.phase.kind !== "active") return undefined;
  const seats = findRiverEntrySeats(state);
  if (!seats) return undefined;
  const paid0 = state.streetBets[seats[0]];
  const paid1 = state.streetBets[seats[1]];
  const pot0 = state.pot - paid0 - paid1;
  /** @type {RiverCentsPair} */
  const stacks0 = [
    seatStack(state.seats[seats[0]]) + paid0,
    seatStack(state.seats[seats[1]]) + paid1,
  ];
  if (pot0 <= 0 || stacks0[0] <= 0 || stacks0[1] <= 0) {
    throw new Error(
      `Invalid river-entry state (pot0=${pot0}, stacks=${stacks0.join(",")})`,
    );
  }
  return { actingSeat: state.phase.actingSeat, seats, pot0, stacks0 };
}

/**
 * @param {Cents} currentBet
 * @param {Cents} potAfterCall
 * @param {Cents} allInTo
 * @param {Cents} bigBlind
 * @param {number} raises
 * @param {boolean} offPath
 * @returns {Cents[]}
 */
function rawRaiseTargets(
  currentBet,
  potAfterCall,
  allInTo,
  bigBlind,
  raises,
  offPath,
) {
  if (!offPath) {
    return [
      ...buildRaiseCandidates(
        3,
        raises,
        currentBet,
        potAfterCall,
        bigBlind,
      ).values(),
    ];
  }
  if (currentBet === 0) {
    return [currentBet + roundHalfEven(0.65 * potAfterCall)];
  }
  if (allInTo > currentBet + roundHalfEven(1.8 * potAfterCall)) {
    return [currentBet + roundHalfEven(0.85 * potAfterCall)];
  }
  return [];
}

/**
 * @param {Cents} currentBet
 * @param {Cents} lastRaiseSize
 * @param {Cents} potAfterCall
 * @param {Cents} bigBlind
 * @param {Cents} seatBet
 * @param {Cents} stack
 * @param {number} raises
 * @param {boolean} offPath
 * @returns {Cents[]}
 */
function buildRiverRaiseSizes(
  currentBet,
  lastRaiseSize,
  potAfterCall,
  bigBlind,
  seatBet,
  stack,
  raises,
  offPath,
) {
  const allInTo = seatBet + stack;
  const minRaiseTo = minRaiseToAmount(currentBet, lastRaiseSize, bigBlind);
  if (allInTo <= minRaiseTo) return [allInTo];

  const entries = rawRaiseTargets(
    currentBet,
    potAfterCall,
    allInTo,
    bigBlind,
    raises,
    offPath,
  ).map((rawTo, idx) => ({ key: idx, rawTo }));
  const accepted = filterDistinctRaiseTargets(
    entries,
    minRaiseTo,
    seatBet,
    stack,
    bigBlind,
  ).map((entry) => entry.raiseTo);
  accepted.push(allInTo);
  return accepted;
}

/** @param {TreeAction} act */
function actionOrderKey(act) {
  if (act.kind === "fold") return 0;
  return act.kind === "call" ? 1 : 2;
}

/**
 * @param {TreeAction[]} actions
 * @param {ActionRecord} obs
 */
function ensureObservedRaise(actions, obs) {
  if (obs.action.kind !== "raise") return;
  const obsTo = obs.action.to;
  if (actions.some((a) => a.kind === "raise" && a.to === obsTo)) return;
  actions.push({ kind: "raise", to: obsTo });
  actions.sort((a, b) => {
    const d = actionOrderKey(a) - actionOrderKey(b);
    if (d !== 0) return d;
    return (a.kind === "raise" ? a.to : 0) - (b.kind === "raise" ? b.to : 0);
  });
}

/** @param {NodeCursor} cur */
function maxCursorBet(cur) {
  let maxBet = 0;
  for (const bet of cur.bets) if (bet > maxBet) maxBet = bet;
  return maxBet;
}

/** @param {NodeCursor} cur */
function hasOtherLiveChips(cur) {
  return cur.rems.some((rem, q) => q !== cur.player && rem > 0);
}

/** @param {LegalAction[]} targetLegal @returns {TreeAction[]} */
function legalActionsToTree(targetLegal) {
  return targetLegal.map((la) =>
    la.kind === "fold"
      ? { kind: "fold" }
      : la.kind === "checkCall"
        ? { kind: "call" }
        : { kind: "raise", to: la.raiseTo },
  );
}

/** @param {RiverActionStatus} status @param {Cents} currentBet @param {Cents} bigBlind */
function canStatusReopen(status, currentBet, bigBlind) {
  return canReopenAtBet(
    status.kind === "acted" ? status.atBet : undefined,
    currentBet,
    bigBlind,
  );
}

/** @typedef {{ pot0: Cents, bigBlind: Cents, riverHist: ActionRecord[], targetLegal: LegalAction[] }} TreeEnv */

/** @param {NodeCursor} cur @param {Cents} currentBet @param {TreeEnv} env @param {boolean} offPath @param {TreeAction[]} actions */
function appendRaiseActions(cur, currentBet, env, offPath, actions) {
  const myBet = cur.bets[cur.player];
  const myRem = cur.rems[cur.player];
  const toCall = Math.max(0, currentBet - myBet);
  const maxRaises = offPath ? MAX_OFF_PATH_RAISES : MAX_ON_PATH_RAISES;
  const canRaise =
    canStatusReopen(cur.statuses[cur.player], currentBet, env.bigBlind) &&
    myRem > toCall &&
    hasOtherLiveChips(cur) &&
    cur.raises < maxRaises;
  if (!canRaise) return;
  let sumBets = 0;
  for (const bet of cur.bets) sumBets += bet;
  const potAfterCall = env.pot0 + sumBets + Math.min(toCall, myRem);
  for (const to of buildRiverRaiseSizes(
    currentBet,
    cur.lastRaiseSize,
    potAfterCall,
    env.bigBlind,
    myBet,
    myRem,
    cur.raises,
    offPath,
  )) {
    actions.push({ kind: "raise", to });
  }
}

/** @param {NodeCursor} cur @param {TreeEnv} env @returns {TreeAction[]} */
function actionsForNode(cur, env) {
  if (cur.histIdx === env.riverHist.length)
    return legalActionsToTree(env.targetLegal);
  const currentBet = maxCursorBet(cur);
  const offPath = cur.histIdx < 0;
  /** @type {TreeAction[]} */
  const actions = [];
  if (currentBet > cur.bets[cur.player]) actions.push({ kind: "fold" });
  actions.push({ kind: "call" });
  appendRaiseActions(cur, currentBet, env, offPath, actions);
  if (!offPath)
    ensureObservedRaise(actions, itemAt(env.riverHist, cur.histIdx));
  return actions;
}

/** @param {ActionRecord | undefined} obs @param {RiverPlayer} actor @param {Map<SeatIndex, RiverPlayer>} seatToPlayer @param {TreeAction} act */
function matchesObservedAction(obs, actor, seatToPlayer, act) {
  if (!obs || seatToPlayer.get(obs.seat) !== actor) return false;
  if (obs.action.kind === "fold" && act.kind === "fold") return true;
  if (obs.action.kind === "call" && act.kind === "call") return true;
  return (
    obs.action.kind === "raise" &&
    act.kind === "raise" &&
    obs.action.to === act.to
  );
}

/** @param {NodeCursor} cur @param {TreeAction} act @param {number} nextHistIdx @param {Cents} pot0 @returns {{ kind: "terminal", node: FoldNode | ShowdownNode } | { kind: "continue", cursor: NodeCursor }} */
function applyCursorAction(cur, act, nextHistIdx, pot0) {
  const p = cur.player;
  /** @type {RiverPlayer} */
  const nextPlayer = p === 0 ? 1 : 0;
  if (act.kind === "fold") {
    return {
      kind: "terminal",
      node: {
        kind: "fold",
        winner: nextPlayer,
        contribs: [cur.bets[0] / pot0, cur.bets[1] / pot0],
      },
    };
  }
  const currentBet = maxCursorBet(cur);
  /** @type {[Cents, Cents]} */
  const bets = [cur.bets[0], cur.bets[1]];
  /** @type {[Cents, Cents]} */
  const rems = [cur.rems[0], cur.rems[1]];
  /** @type {[RiverActionStatus, RiverActionStatus]} */
  const statuses = [cur.statuses[0], cur.statuses[1]];
  const tr = computeBetTransition(
    currentBet,
    cur.bets[p],
    cur.rems[p],
    cur.lastRaiseSize,
    cur.raises,
    act,
  );
  bets[p] = tr.newBet;
  rems[p] = tr.newRem;
  statuses[p] = { kind: "acted", atBet: tr.newCurrentBet };
  const nextMustAct =
    rems[nextPlayer] > 0 &&
    (statuses[nextPlayer].kind === "unacted" ||
      bets[nextPlayer] < tr.newCurrentBet);
  if (nextMustAct) {
    return {
      kind: "continue",
      cursor: {
        player: nextPlayer,
        bets,
        rems,
        statuses,
        lastRaiseSize: tr.lastRaiseSize,
        raises: tr.raisesThisStreet,
        histIdx: nextHistIdx,
      },
    };
  }
  return {
    kind: "terminal",
    node: { kind: "showdown", contribs: [bets[0] / pot0, bets[1] / pot0] },
  };
}

/** @param {NLHEState} state @param {RiverSubgameInfo} info @param {LegalAction[]} targetLegal @returns {{ root: DecisionNode, targetNode: DecisionNode }} */
export function buildRiverSubgameTree(state, info, targetLegal) {
  const env = {
    pot0: info.pot0,
    bigBlind: state.bigBlind,
    riverHist: state.history.filter((h) => h.street === 3),
    targetLegal,
  };
  /** @type {Map<SeatIndex, RiverPlayer>} */
  const seatToPlayer = new Map(
    info.seats.map((seat, idx) => [seat, playerAt(idx)]),
  );
  /** @type {DecisionNode | undefined} */
  let targetNode;

  /** @param {NodeCursor} cur @returns {DecisionNode} */
  function buildNode(cur) {
    const isTarget = cur.histIdx === env.riverHist.length;
    const actions = actionsForNode(cur, env);
    const obs =
      cur.histIdx >= 0 && cur.histIdx < env.riverHist.length
        ? itemAt(env.riverHist, cur.histIdx)
        : undefined;
    /** @type {RiverNode[]} */
    const children = [];
    for (const act of actions) {
      const nextHistIdx = matchesObservedAction(
        obs,
        cur.player,
        seatToPlayer,
        act,
      )
        ? cur.histIdx + 1
        : -1;
      const step = applyCursorAction(cur, act, nextHistIdx, env.pot0);
      children.push(
        step.kind === "terminal" ? step.node : buildNode(step.cursor),
      );
    }
    const [firstChild, ...restChildren] = children;
    if (!firstChild)
      throw new Error("Decision node must have at least one legal action");
    /** @type {[RiverNode, ...RiverNode[]]} */
    const nonEmptyChildren = [firstChild, ...restChildren];
    /** @type {DecisionNode} */
    const node = {
      kind: "decision",
      player: cur.player,
      children: nonEmptyChildren,
      regrets: new Float32Array(nonEmptyChildren.length * RIVER_COMBOS),
      stratSum: new Float32Array(nonEmptyChildren.length * RIVER_COMBOS),
      isTarget,
    };
    if (isTarget) targetNode = node;
    return node;
  }

  const root = buildNode({
    player: 0,
    bets: [0, 0],
    rems: info.stacks0,
    statuses: [{ kind: "unacted" }, { kind: "unacted" }],
    lastRaiseSize: env.bigBlind,
    raises: 0,
    histIdx: 0,
  });
  if (!targetNode)
    throw new Error("Failed to locate current river decision in subgame tree");
  return { root, targetNode };
}
