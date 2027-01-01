import { at } from "./at.js";

/**
 * One entry per seat of the table.
 * @template T
 * @typedef {T[] & Record<SeatIndex, T>} PerSeat
 */

/**
 * @typedef {import("../poker/types.js").Cents} Cents
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./cards.js").Street} Street
 * @typedef {0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8} SeatIndex
 * @typedef {0 | 1 | 2 | 3 | 4 | 5} SixMaxPosition
 * @typedef {2 | 3 | 4 | 5 | 6 | 7} RaiseActionId
 * @typedef {[CardId, CardId]} HoleCards
 * @typedef {[CardId, CardId, CardId, CardId, CardId]} FiveCardBoard
 * @typedef {{ kind: "fold", actionId: 0 }} LegalFold
 * @typedef {{ kind: "checkCall", actionId: 1 }} LegalCheckCall
 * @typedef {{ kind: "raise", actionId: RaiseActionId, raiseTo: Cents }} LegalRaise
 * @typedef {LegalFold | LegalCheckCall | LegalRaise} LegalAction
 * @typedef {{ kind: "fold" } | { kind: "call" } | { kind: "raise", to: Cents }} ConcreteAction
 * @typedef {{ kind: "fold" } | { kind: "call", amountBb: number, potRatio: number } | { kind: "raise", to: Cents, isAllIn: boolean, amountBb: number, potRatio: number }} RecordedAction
 * @typedef {{ seat: SeatIndex, street: Street, action: RecordedAction, stackAfterBb: number }} ActionRecord
 * @typedef {{ kind: "active", stack: Cents } | { kind: "allIn" } | { kind: "folded", stack: Cents }} SeatState
 * @typedef {{ kind: "active", actingSeat: SeatIndex } | { kind: "terminal" }} HandPhase
 * @typedef {{ kind: "none" } | { kind: "postflopOnly", last: SeatIndex } | { kind: "withPreflop", preflop: SeatIndex, last: SeatIndex }} AggressorState
 * @typedef {object} NLHEState
 * @property {number} numSeats
 * @property {SeatIndex} button
 * @property {Cents} smallBlind
 * @property {Cents} bigBlind
 * @property {PerSeat<Cents>} initialStacks
 * @property {PerSeat<SeatState>} seats
 * @property {PerSeat<Cents>} streetBets
 * @property {PerSeat<Cents>} totalBets
 * @property {PerSeat<boolean>} hasActed
 * @property {PerSeat<Cents>} actedAtBet
 * @property {PerSeat<HoleCards>} hole
 * @property {FiveCardBoard} board
 * @property {Street} street
 * @property {Cents} pot
 * @property {Cents} currentBet
 * @property {Cents} lastRaiseSize
 * @property {number} raisesThisStreet
 * @property {HandPhase} phase
 * @property {ActionRecord[]} history
 * @property {AggressorState} aggressors
 * @property {SeatIndex} sbSeat
 * @property {SeatIndex} bbSeat
 * @property {boolean} hasPreflopCall
 */

export const NUM_SEATS = 6;
export const FULL_RING_SEATS = 9;
export const NUM_ACTIONS = 8;
/** @type {Cents} */
const SMALL_BLIND = 50;
/** @type {Cents} */
const BIG_BLIND = 100;
const MAX_RAISES_PER_STREET = 4;
const MAX_PREFLOP_OPEN_ALL_IN_BB = 30;

const ACT_FOLD = 0;
export const ACT_CHECK_CALL = 1;
const ACT_RAISE_SMALL = 2;
const ACT_RAISE_MED = 3;
const ACT_RAISE_LARGE = 4;
const ACT_RAISE_POT = 5;
const ACT_RAISE_OVERBET = 6;
const ACT_ALL_IN = 7;

/** @type {readonly [0, 3, 4, 5]} */
export const VISIBLE_BOARD_CARDS = [0, 3, 4, 5];
/** @type {readonly SeatIndex[]} */
export const SEAT_INDICES = [0, 1, 2, 3, 4, 5, 6, 7, 8];
/** @type {readonly SixMaxPosition[]} */
const SIX_MAX_POSITIONS = [0, 1, 2, 3, 4, 5];
/** @type {readonly RaiseActionId[]} */
const RAISE_SLOTS = [
  ACT_RAISE_SMALL,
  ACT_RAISE_MED,
  ACT_RAISE_LARGE,
  ACT_RAISE_POT,
  ACT_RAISE_OVERBET,
];

/**
 * @param {{ numSeats: number }} table
 * @param {number} seat
 * @returns {SeatIndex}
 */
export function seatAtOffset({ numSeats }, seat) {
  return at(SEAT_INDICES, ((seat % numSeats) + numSeats) % numSeats);
}

/** @param {{ numSeats: number }} table */
export function seatsOf({ numSeats }) {
  return SEAT_INDICES.slice(0, numSeats);
}

/**
 * @template T
 * @param {{ numSeats: number }} table
 * @param {(seat: SeatIndex) => T} create
 * @returns {PerSeat<T>}
 */
export function perSeat(table, create) {
  return /** @type {PerSeat<T>} */ (seatsOf(table).map(create));
}

/**
 * Where a player sits among those dealt in, as a six-max position: 0 is the
 * button and 5 the cutoff, however many seats are empty. Nobody holds position
 * 0 when the button is on an empty seat.
 * @param {Pick<NLHEState, "numSeats" | "button" | "initialStacks">} state
 * @param {SeatIndex} seat
 * @returns {SixMaxPosition}
 */
export function sixMaxPosition(state, seat) {
  const dealt = seatsOf(state)
    .map((offset) => seatAtOffset(state, state.button + offset))
    .filter((candidate) => state.initialStacks[candidate] > 0);
  const deadButton = Number(state.initialStacks[state.button] === 0);
  const order = dealt.indexOf(seat) + deadButton;
  const beforeCutoff = dealt.length - 1 + deadButton - order;
  return at(
    SIX_MAX_POSITIONS,
    order < 3 ? order : Math.max(3, 5 - beforeCutoff),
  );
}

/** @param {number} value */
export function roundHalfEven(value) {
  const floored = Math.floor(value);
  const diff = value - floored;
  if (diff > 0.5) return floored + 1;
  if (diff < 0.5) return floored;
  return floored % 2 === 0 ? floored : floored + 1;
}

/**
 * @param {SeatState} seat
 * @returns {Cents}
 */
export function seatStack(seat) {
  return seat.kind === "allIn" ? 0 : seat.stack;
}

/**
 * Only seats with chips behind post blinds or act.
 * @param {PerSeat<SeatState>} seats
 * @param {SeatIndex} idx
 * @returns {{ kind: "active", stack: Cents }}
 */
function requireActiveSeat(seats, idx) {
  return /** @type {{ kind: "active", stack: Cents }} */ (seats[idx]);
}

/**
 * @param {{ kind: "active", stack: Cents }} seat
 * @param {Cents} paid
 * @returns {SeatState}
 */
function deductChips(seat, paid) {
  const rem = seat.stack - paid;
  return rem === 0 ? { kind: "allIn" } : { kind: "active", stack: rem };
}

/**
 * @param {Cents} currentBet
 * @param {Cents} seatBet
 */
function canSeatFold(currentBet, seatBet) {
  return currentBet > seatBet;
}

/**
 * @param {boolean} canReopen
 * @param {Cents} stack
 * @param {Cents} currentBet
 * @param {Cents} seatBet
 */
function canSeatRaise(canReopen, stack, currentBet, seatBet) {
  return canReopen && stack > Math.max(0, currentBet - seatBet);
}

/**
 * @param {Cents} currentBet
 * @param {Cents} lastRaiseSize
 * @param {Cents} bigBlind
 * @returns {Cents}
 */
export function minRaiseToAmount(currentBet, lastRaiseSize, bigBlind) {
  return currentBet === 0
    ? bigBlind
    : currentBet + Math.max(bigBlind, lastRaiseSize);
}

/**
 * @param {Cents | undefined} actedAtBet
 * @param {Cents} currentBet
 * @param {Cents} bigBlind
 */
export function canReopenAtBet(actedAtBet, currentBet, bigBlind) {
  if (actedAtBet === undefined) return true;
  return currentBet - actedAtBet >= bigBlind && currentBet > actedAtBet;
}

/**
 * @param {NLHEState} state
 * @param {SeatIndex} seat
 */
function canReopenBetting(state, seat) {
  return canReopenAtBet(
    state.hasActed[seat] ? state.actedAtBet[seat] : undefined,
    state.currentBet,
    state.bigBlind,
  );
}

/**
 * @param {Street} street
 * @param {number} raisesThisStreet
 * @param {Cents} currentBet
 * @param {Cents} potAfterCall
 * @param {Cents} bigBlind
 * @returns {Map<RaiseActionId, Cents>}
 */
export function buildRaiseCandidates(
  street,
  raisesThisStreet,
  currentBet,
  potAfterCall,
  bigBlind,
) {
  /** @type {Map<RaiseActionId, Cents>} */
  const candidates = new Map();
  if (street === 0) {
    if (raisesThisStreet === 0) {
      candidates.set(ACT_RAISE_SMALL, roundHalfEven(2.5 * bigBlind));
      candidates.set(ACT_RAISE_POT, currentBet + potAfterCall);
    } else if (raisesThisStreet === 1) {
      candidates.set(ACT_RAISE_SMALL, roundHalfEven(3.0 * currentBet));
      candidates.set(ACT_RAISE_LARGE, roundHalfEven(4.2 * currentBet));
    } else {
      candidates.set(ACT_RAISE_SMALL, roundHalfEven(2.4 * currentBet));
    }
    return candidates;
  }
  if (street === 1) {
    candidates.set(
      ACT_RAISE_SMALL,
      currentBet + roundHalfEven(0.33 * potAfterCall),
    );
    candidates.set(
      ACT_RAISE_LARGE,
      currentBet + roundHalfEven(0.75 * potAfterCall),
    );
    candidates.set(
      ACT_RAISE_OVERBET,
      currentBet + roundHalfEven(1.5 * potAfterCall),
    );
    return candidates;
  }
  candidates.set(ACT_RAISE_MED, currentBet + roundHalfEven(0.4 * potAfterCall));
  candidates.set(
    ACT_RAISE_POT,
    currentBet + roundHalfEven(0.85 * potAfterCall),
  );
  candidates.set(
    ACT_RAISE_OVERBET,
    currentBet + roundHalfEven(1.5 * potAfterCall),
  );
  return candidates;
}

/**
 * @template T
 * @param {readonly { key: T, rawTo: Cents }[]} entries
 * @param {Cents} minRaiseTo
 * @param {Cents} seatBet
 * @param {Cents} stack
 * @param {Cents} bigBlind
 * @returns {Array<{ key: T, raiseTo: Cents }>}
 */
export function filterDistinctRaiseTargets(
  entries,
  minRaiseTo,
  seatBet,
  stack,
  bigBlind,
) {
  const allInTo = seatBet + stack;
  const nearAllIn = seatBet + roundHalfEven(0.85 * stack);
  /** @type {Array<{ key: T, raiseTo: Cents }>} */
  const accepted = [];
  for (const { key, rawTo } of entries) {
    const amt = Math.max(minRaiseTo, rawTo);
    if (amt >= nearAllIn || amt >= allInTo) continue;
    const dup = accepted.some(
      (prev) =>
        Math.abs(amt - prev.raiseTo) <=
        Math.max(Math.trunc(bigBlind / 2), Math.trunc(0.12 * prev.raiseTo)),
    );
    if (!dup) accepted.push({ key, raiseTo: amt });
  }
  return accepted;
}

/**
 * @param {NLHEState} state
 * @param {Cents} stack
 * @param {Cents} seatBet
 * @param {Cents} toCall
 * @param {Cents} allInTo
 * @returns {LegalRaise[]}
 */
function computeLegalRaises(state, stack, seatBet, toCall, allInTo) {
  const minRaiseTo = minRaiseToAmount(
    state.currentBet,
    state.lastRaiseSize,
    state.bigBlind,
  );
  if (allInTo <= minRaiseTo) {
    return [{ kind: "raise", actionId: ACT_ALL_IN, raiseTo: allInTo }];
  }
  const candidates = buildRaiseCandidates(
    state.street,
    state.raisesThisStreet,
    state.currentBet,
    state.pot + toCall,
    state.bigBlind,
  );
  /** @type {Array<{ key: RaiseActionId, rawTo: Cents }>} */
  const ordered = [];
  for (const actId of RAISE_SLOTS) {
    const rawTo = candidates.get(actId);
    if (rawTo !== undefined) ordered.push({ key: actId, rawTo });
  }
  /** @type {LegalRaise[]} */
  const raises = filterDistinctRaiseTargets(
    ordered,
    minRaiseTo,
    seatBet,
    stack,
    state.bigBlind,
  ).map(({ key, raiseTo }) => ({ kind: "raise", actionId: key, raiseTo }));
  const skipOpenAllIn =
    state.street === 0 &&
    state.raisesThisStreet === 0 &&
    allInTo > MAX_PREFLOP_OPEN_ALL_IN_BB * state.bigBlind;
  if (!skipOpenAllIn) {
    raises.push({ kind: "raise", actionId: ACT_ALL_IN, raiseTo: allInTo });
  }
  return raises;
}

/**
 * @param {NLHEState} state
 * @param {SeatIndex} s
 * @param {Cents} toCall
 * @param {boolean} canRaise
 */
function isOpenLimpForbidden(state, s, toCall, canRaise) {
  return (
    state.street === 0 &&
    state.raisesThisStreet === 0 &&
    toCall > 0 &&
    !state.hasPreflopCall &&
    s !== state.sbSeat &&
    canRaise
  );
}

/**
 * @param {NLHEState} state
 * @returns {LegalAction[]}
 */
export function computeLegalActions(state) {
  if (state.phase.kind !== "active") return [];
  const s = state.phase.actingSeat;
  const seatBet = state.streetBets[s];
  const stack = requireActiveSeat(state.seats, s).stack;
  const toCall = Math.max(0, state.currentBet - seatBet);
  const allInTo = seatBet + stack;

  const canRaise =
    canSeatRaise(
      canReopenBetting(state, s),
      stack,
      state.currentBet,
      seatBet,
    ) && state.raisesThisStreet < MAX_RAISES_PER_STREET;

  /** @type {LegalAction[]} */
  const actions = [];
  if (canSeatFold(state.currentBet, seatBet)) {
    actions.push({ kind: "fold", actionId: ACT_FOLD });
  }
  if (!isOpenLimpForbidden(state, s, toCall, canRaise)) {
    actions.push({ kind: "checkCall", actionId: ACT_CHECK_CALL });
  }

  if (canRaise) {
    actions.push(...computeLegalRaises(state, stack, seatBet, toCall, allInTo));
  }
  return actions;
}

/**
 * @param {{ numSeats: number }} table
 * @param {SeatIndex} start
 * @param {Set<SeatIndex>} activeSet
 * @returns {SeatIndex}
 */
function nextClockwiseIn(table, start, activeSet) {
  const clockwise = seatsOf(table).map((off) =>
    seatAtOffset(table, start + off + 1),
  );
  return /** @type {SeatIndex} */ (
    clockwise.find((seat) => activeSet.has(seat))
  );
}

/**
 * @param {NLHEState} state
 * @param {SeatIndex} afterSeat
 * @returns {SeatIndex | undefined}
 */
function findNextActor(state, afterSeat) {
  for (let off = 1; off <= state.numSeats; off += 1) {
    const s = seatAtOffset(state, afterSeat + off);
    if (state.seats[s].kind !== "active") continue;
    if (!state.hasActed[s] || state.streetBets[s] < state.currentBet) return s;
  }
  return undefined;
}

/** @param {NLHEState} state */
function countLiveSeats(state) {
  return state.seats.filter((seat) => seat.kind !== "folded").length;
}

/** @param {NLHEState} state */
function countActiveSeats(state) {
  return state.seats.filter((seat) => seat.kind === "active").length;
}

/** @type {Record<0 | 1 | 2, Street>} */
const NEXT_STREET = { 0: 1, 1: 2, 2: 3 };

/** @param {NLHEState} state */
function advanceStreet(state) {
  if (state.street === 3 || countLiveSeats(state) <= 1) {
    state.phase = { kind: "terminal" };
    return;
  }
  state.street = NEXT_STREET[state.street];
  state.streetBets.fill(0);
  state.hasActed.fill(false);
  state.actedAtBet.fill(0);
  state.currentBet = 0;
  state.lastRaiseSize = state.bigBlind;
  state.raisesThisStreet = 0;

  if (countActiveSeats(state) <= 1) {
    state.phase = { kind: "terminal" };
    return;
  }
  // A new street gives every seat with chips behind a turn to act.
  const nxt = /** @type {SeatIndex} */ (findNextActor(state, state.button));
  state.phase = { kind: "active", actingSeat: nxt };
}

/**
 * @param {NLHEState} state
 * @param {SeatIndex} s
 * @param {{ kind: "active", stack: Cents }} activeSeat
 */
function applyFold(state, s, activeSeat) {
  if (!canSeatFold(state.currentBet, state.streetBets[s])) {
    throw new Error(`seat ${s} cannot fold when facing no bet`);
  }
  state.seats[s] = { kind: "folded", stack: activeSeat.stack };
  state.history.push({
    seat: s,
    street: state.street,
    action: { kind: "fold" },
    stackAfterBb: activeSeat.stack / state.bigBlind,
  });
}

/**
 * @param {Cents} currentBet
 * @param {Cents} seatBet
 * @param {Cents} stack
 * @param {Cents} lastRaiseSize
 * @param {number} raisesThisStreet
 * @param {{ kind: "call" } | { kind: "raise", to: Cents }} action
 * @returns {{ paid: Cents, newBet: Cents, newRem: Cents, newCurrentBet: Cents, lastRaiseSize: Cents, raisesThisStreet: number }}
 */
export function computeBetTransition(
  currentBet,
  seatBet,
  stack,
  lastRaiseSize,
  raisesThisStreet,
  action,
) {
  if (action.kind === "call") {
    const paid = Math.min(Math.max(0, currentBet - seatBet), stack);
    const newBet = seatBet + paid;
    return {
      paid,
      newBet,
      newRem: stack - paid,
      newCurrentBet: Math.max(currentBet, newBet),
      lastRaiseSize,
      raisesThisStreet,
    };
  }
  const paid = action.to - seatBet;
  const inc = action.to - currentBet;
  return {
    paid,
    newBet: action.to,
    newRem: stack - paid,
    newCurrentBet: action.to,
    lastRaiseSize: inc >= lastRaiseSize ? inc : lastRaiseSize,
    raisesThisStreet: raisesThisStreet + 1,
  };
}

/**
 * @param {NLHEState} state
 * @param {SeatIndex} s
 * @param {{ kind: "active", stack: Cents }} activeSeat
 */
function applyCall(state, s, activeSeat) {
  const potBefore = state.pot;
  const bb = state.bigBlind;
  const tr = computeBetTransition(
    state.currentBet,
    state.streetBets[s],
    activeSeat.stack,
    state.lastRaiseSize,
    state.raisesThisStreet,
    { kind: "call" },
  );
  const nextSeat = deductChips(activeSeat, tr.paid);
  state.seats[s] = nextSeat;
  state.streetBets[s] = tr.newBet;
  state.totalBets[s] += tr.paid;
  state.pot += tr.paid;
  if (state.street === 0) state.hasPreflopCall = true;
  state.history.push({
    seat: s,
    street: state.street,
    action: {
      kind: "call",
      amountBb: tr.paid / bb,
      potRatio: tr.paid / Math.max(potBefore, bb),
    },
    stackAfterBb: seatStack(nextSeat) / bb,
  });
}

/**
 * @param {AggressorState} aggressors
 * @param {Street} street
 * @param {SeatIndex} seat
 * @returns {AggressorState}
 */
function recordRaiseAggressor(aggressors, street, seat) {
  if (street === 0) return { kind: "withPreflop", preflop: seat, last: seat };
  if (aggressors.kind === "withPreflop") {
    return { kind: "withPreflop", preflop: aggressors.preflop, last: seat };
  }
  return { kind: "postflopOnly", last: seat };
}

/**
 * @param {NLHEState} state
 * @param {SeatIndex} s
 * @param {{ kind: "active", stack: Cents }} activeSeat
 * @param {Cents} targetTo
 */
function applyRaise(state, s, activeSeat, targetTo) {
  const prevBet = state.streetBets[s];
  const allInTo = prevBet + activeSeat.stack;
  const minTo = minRaiseToAmount(
    state.currentBet,
    state.lastRaiseSize,
    state.bigBlind,
  );
  if (
    !canSeatRaise(
      canReopenBetting(state, s),
      activeSeat.stack,
      state.currentBet,
      prevBet,
    )
  ) {
    throw new Error(`seat ${s} cannot raise`);
  }
  if (targetTo > allInTo || (targetTo < minTo && targetTo !== allInTo)) {
    throw new Error(
      `illegal raise to ${targetTo} for seat ${s} (min=${minTo}, all_in=${allInTo})`,
    );
  }
  const potBefore = state.pot;
  const bb = state.bigBlind;
  const prevCurrent = state.currentBet;
  const tr = computeBetTransition(
    prevCurrent,
    prevBet,
    activeSeat.stack,
    state.lastRaiseSize,
    state.raisesThisStreet,
    { kind: "raise", to: targetTo },
  );
  const nextSeat = deductChips(activeSeat, tr.paid);
  state.seats[s] = nextSeat;
  state.streetBets[s] = tr.newBet;
  state.totalBets[s] += tr.paid;
  state.pot += tr.paid;
  state.currentBet = tr.newCurrentBet;
  state.lastRaiseSize = tr.lastRaiseSize;
  state.raisesThisStreet = tr.raisesThisStreet;
  state.aggressors = recordRaiseAggressor(state.aggressors, state.street, s);
  state.history.push({
    seat: s,
    street: state.street,
    action: {
      kind: "raise",
      to: targetTo,
      isAllIn: nextSeat.kind === "allIn",
      amountBb: tr.paid / bb,
      potRatio: tr.paid / Math.max(potBefore, bb),
    },
    stackAfterBb: seatStack(nextSeat) / bb,
  });
}

/**
 * @param {NLHEState} state
 * @param {ConcreteAction} action
 */
export function applyConcreteActionInPlace(state, action) {
  if (state.phase.kind !== "active") {
    throw new Error("Cannot apply action to a terminal hand");
  }
  const s = state.phase.actingSeat;
  const activeSeat = requireActiveSeat(state.seats, s);

  if (action.kind === "fold") applyFold(state, s, activeSeat);
  else if (action.kind === "call") applyCall(state, s, activeSeat);
  else applyRaise(state, s, activeSeat, action.to);

  state.hasActed[s] = true;
  state.actedAtBet[s] = state.currentBet;
  if (countLiveSeats(state) <= 1) {
    state.phase = { kind: "terminal" };
    return;
  }
  const nxt = findNextActor(state, s);
  if (nxt === undefined) advanceStreet(state);
  else state.phase = { kind: "active", actingSeat: nxt };
}

/**
 * @param {PerSeat<SeatState>} seats
 * @param {PerSeat<Cents>} streetBets
 * @param {PerSeat<Cents>} totalBets
 * @param {SeatIndex} seatIdx
 * @param {Cents} blindAmount
 * @returns {Cents}
 */
function postBlind(seats, streetBets, totalBets, seatIdx, blindAmount) {
  const active = requireActiveSeat(seats, seatIdx);
  const paid = Math.min(blindAmount, active.stack);
  seats[seatIdx] = deductChips(active, paid);
  streetBets[seatIdx] = paid;
  totalBets[seatIdx] = paid;
  return paid;
}

/**
 * @param {PerSeat<SeatState>} seats
 * @param {PerSeat<Cents>} streetBets
 * @param {SeatIndex} bbSeat
 * @returns {HandPhase}
 */
function resolveOpeningPhase(seats, streetBets, bbSeat) {
  const table = { numSeats: seats.length };
  const firstActor = seatsOf(table)
    .map((off) => seatAtOffset(table, bbSeat + off + 1))
    .find((seat) => seats[seat].kind === "active");
  const canActCount = seats.filter((st) => st.kind === "active").length;
  const allMatched = seatsOf(table).every(
    (idx) => seats[idx].kind !== "active" || streetBets[idx] === BIG_BLIND,
  );
  if (firstActor === undefined || (canActCount <= 1 && allMatched)) {
    return { kind: "terminal" };
  }
  return { kind: "active", actingSeat: firstActor };
}

/**
 * @param {Cents} chips
 * @returns {SeatState}
 */
function initialSeatState(chips) {
  return chips === 0
    ? { kind: "folded", stack: 0 }
    : { kind: "active", stack: chips };
}

/**
 * @param {SeatIndex} button
 * @param {PerSeat<Cents>} stacks
 * @param {PerSeat<HoleCards>} hole
 * @param {FiveCardBoard} board
 * @returns {NLHEState}
 */
export function dealInitialState(button, stacks, hole, board) {
  const table = { numSeats: stacks.length };
  const active = seatsOf(table).filter((idx) => stacks[idx] > 0);
  if (active.length < 2) throw new Error("Need at least 2 players with chips");
  const activeSet = new Set(active);

  const seats = perSeat(table, (seat) => initialSeatState(stacks[seat]));
  const streetBets = perSeat(table, () => 0);
  const totalBets = perSeat(table, () => 0);

  const firstActive = /** @type {SeatIndex} */ (active[0]);
  const sbSeat =
    active.length === 2
      ? activeSet.has(button)
        ? button
        : firstActive
      : nextClockwiseIn(table, button, activeSet);
  const bbSeat = nextClockwiseIn(table, sbSeat, activeSet);

  const sbAmt = postBlind(seats, streetBets, totalBets, sbSeat, SMALL_BLIND);
  const bbAmt = postBlind(seats, streetBets, totalBets, bbSeat, BIG_BLIND);

  return {
    numSeats: table.numSeats,
    button,
    smallBlind: SMALL_BLIND,
    bigBlind: BIG_BLIND,
    initialStacks: stacks,
    seats,
    streetBets,
    totalBets,
    hasActed: perSeat(table, () => false),
    actedAtBet: perSeat(table, () => 0),
    hole,
    board,
    street: 0,
    pot: sbAmt + bbAmt,
    currentBet: BIG_BLIND,
    lastRaiseSize: BIG_BLIND,
    raisesThisStreet: 0,
    phase: resolveOpeningPhase(seats, streetBets, bbSeat),
    history: [],
    aggressors: { kind: "none" },
    sbSeat,
    bbSeat,
    hasPreflopCall: false,
  };
}
