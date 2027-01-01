import { addSafeCents } from "../poker/hand-history/contributions.js";
import { ALL_CARD_IDS, parseCard } from "./cards.js";
import {
  FULL_RING_SEATS,
  NUM_SEATS,
  VISIBLE_BOARD_CARDS,
  applyConcreteActionInPlace,
  dealInitialState,
  perSeat,
  seatAtOffset,
  seatsOf,
} from "./state.js";
import { prizePressure } from "./prize-money.js";
import { at } from "./at.js";

/**
 * @typedef {import("../poker/types.js").Cents} Cents
 * @typedef {import("./cards.js").CardId} CardId
 * @typedef {import("./state.js").ConcreteAction} ConcreteAction
 * @typedef {import("./state.js").FiveCardBoard} FiveCardBoard
 * @typedef {import("./state.js").NLHEState} NLHEState
 * @typedef {import("./state.js").SeatIndex} SeatIndex
 * @typedef {import("./state.js").PerSeat<Cents>} Stacks
 * @typedef {import("./prize-money.js").Tournament} Tournament
 * @typedef {import("./prize-money.js").PrizePressure} PrizePressure
 * @typedef {import("./state.js").PerSeat<import("./state.js").HoleCards>} Holes
 */

/** @type {ReadonlySet<number>} */
const VALID_BOARD_LENGTHS = new Set(VISIBLE_BOARD_CARDS);
const TABLE_SIZES = new Set([NUM_SEATS, FULL_RING_SEATS]);

/**
 * @param {unknown} value
 * @param {string} name
 */
function requireSafeInt(value, name) {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${name} must be a safe integer`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} name
 * @param {number} numSeats
 * @returns {SeatIndex}
 */
function requireSeatIndex(value, name, numSeats) {
  const idx = requireSafeInt(value, name);
  const seat = seatsOf({ numSeats })[idx];
  if (seat === undefined) throw new Error(`${name} out of range: ${idx}`);
  return seat;
}

/**
 * @param {unknown} raw
 * @returns {Stacks}
 */
function parseStacks(raw) {
  if (!Array.isArray(raw) || !TABLE_SIZES.has(raw.length)) {
    throw new Error(`expected ${NUM_SEATS} or ${FULL_RING_SEATS} stacks`);
  }
  const parsed = perSeat({ numSeats: raw.length }, (seat) => {
    const chips = requireSafeInt(raw[seat], "stack");
    if (chips < 0) throw new Error("stacks must be non-negative");
    return chips;
  });
  parsed.reduce((sum, chips) => addSafeCents(sum, chips, "table stacks"), 0);
  return parsed;
}

/**
 * @param {unknown} raw
 * @returns {[CardId, CardId]}
 */
function parseHoleCards(raw) {
  if (!Array.isArray(raw) || raw.length !== 2) {
    throw new Error("hole must be a list of 2 card strings");
  }
  const c0 = raw[0];
  const c1 = raw[1];
  if (typeof c0 !== "string" || typeof c1 !== "string") {
    throw new Error("hole must be a list of 2 card strings");
  }
  return [parseCard(c0), parseCard(c1)];
}

/**
 * @param {unknown} raw
 * @returns {CardId[]}
 */
function parseBoardCards(raw) {
  if (!Array.isArray(raw) || !raw.every((c) => typeof c === "string")) {
    throw new Error("board must be a list of card strings");
  }
  if (!VALID_BOARD_LENGTHS.has(raw.length)) {
    throw new Error(`invalid board length: ${raw.length}`);
  }
  return raw.map(parseCard);
}

/**
 * @param {unknown} raw
 * @returns {ConcreteAction}
 */
function parseProtocolAction(raw) {
  if (typeof raw !== "object" || !raw || Array.isArray(raw)) {
    throw new Error("action must be an object");
  }
  const rec = /** @type {Record<string, unknown>} */ (raw);
  if (rec.type === "fold") return { kind: "fold" };
  if (rec.type === "call") return { kind: "call" };
  if (rec.type === "raise") {
    const to = requireSafeInt(rec.to, "raise.to");
    if (to <= 0) throw new Error(`raise.to must be positive, got ${to}`);
    return { kind: "raise", to };
  }
  throw new Error(`unknown action type: ${String(rec.type)}`);
}

/**
 * @param {unknown} raw
 * @returns {Tournament | undefined}
 */
function parseTournament(raw) {
  if (raw === undefined) return undefined;
  const { prizes, others } = /** @type {Record<string, unknown>} */ (raw ?? {});
  if (!Array.isArray(prizes) || !Array.isArray(others)) {
    throw new Error("tournament must list prizes and others");
  }
  const [first, second = 0] = prizes;
  const falls = prizes.every(
    (prize, place) =>
      Number.isFinite(prize) &&
      prize > 0 &&
      (place === 0 || prize <= prizes[place - 1]),
  );
  if (!falls || !(first > second)) {
    throw new Error("prizes must fall from first place down");
  }
  if (others.some((stack) => requireSafeInt(stack, "other stack") <= 0)) {
    throw new Error("other stacks must be positive");
  }
  return { prizes, others };
}

/** @param {unknown} raw */
function parseRequest(raw) {
  if (typeof raw !== "object" || !raw || Array.isArray(raw)) {
    throw new Error("request must be a JSON object");
  }
  const req = /** @type {Record<string, unknown>} */ (raw);
  const id = requireSafeInt(req.id, "id");
  const stacks = parseStacks(req.stacks);
  const button = requireSeatIndex(req.button, "button", stacks.length);
  const seat = requireSeatIndex(req.seat, "seat", stacks.length);
  const hole = parseHoleCards(req.hole);
  const board = parseBoardCards(req.board);

  const visible = [...hole, ...board];
  if (new Set(visible).size !== visible.length) {
    throw new Error("duplicate card in hole/board");
  }
  if (!Array.isArray(req.actions)) {
    throw new Error("actions must be a list of objects");
  }
  return {
    id,
    button,
    stacks,
    seat,
    hole,
    board,
    actions: req.actions.map(parseProtocolAction),
    tournament: parseTournament(req.tournament),
  };
}

/**
 * @param {number} numSeats
 * @param {SeatIndex | undefined} heroSeat
 * @param {readonly CardId[]} heroHole
 * @param {readonly CardId[]} board
 * @returns {{ holes: Holes, paddedBoard: FiveCardBoard }}
 */
function dealPlaceholderDeck(numSeats, heroSeat, heroHole, board) {
  const used = new Set([...heroHole, ...board]);
  const remaining = ALL_CARD_IDS.filter((card) => !used.has(card));
  let ptr = 0;

  /** @param {SeatIndex} seat */
  const dealHole = (seat) => {
    if (seat === heroSeat) return /** @type {[CardId, CardId]} */ (heroHole);
    /** @type {[CardId, CardId]} */
    const pair = [at(remaining, ptr), at(remaining, ptr + 1)];
    ptr += 2;
    return pair;
  };

  const holes = perSeat({ numSeats }, dealHole);

  /** @param {number} idx */
  const dealBoardCard = (idx) => {
    const existing = board[idx];
    if (existing !== undefined) return existing;
    const next = at(remaining, ptr);
    ptr += 1;
    return next;
  };

  /** @type {FiveCardBoard} */
  const paddedBoard = [
    dealBoardCard(0),
    dealBoardCard(1),
    dealBoardCard(2),
    dealBoardCard(3),
    dealBoardCard(4),
  ];
  return { holes, paddedBoard };
}

/**
 * Replays a hand from public state and blocked cards without needing an active turn.
 * @param {{ button: SeatIndex, stacks: Stacks, board: readonly CardId[], blocked: readonly CardId[], actions: readonly ConcreteAction[] }} snapshot
 * @returns {NLHEState}
 */
export function buildHandState({ button, stacks, board, blocked, actions }) {
  const { holes, paddedBoard } = dealPlaceholderDeck(
    stacks.length,
    undefined,
    blocked,
    board,
  );
  const state = dealInitialState(button, stacks, holes, paddedBoard);
  for (const action of actions) applyConcreteActionInPlace(state, action);
  return state;
}

/**
 * Where everyone sits once the button has seat 0 and the big blind has the empty
 * seats behind it, so that the positions missing are the first to act.
 * The blueprint plays the same spot differently depending on which seats are
 * empty, although that changes nothing about the hand.
 * @param {Stacks} stacks
 * @param {SeatIndex} button
 * @returns {readonly SeatIndex[]} The old seat for each new one
 */
function gatherPlayers(stacks, button) {
  const table = { numSeats: stacks.length };
  const [first, ...others] = seatsOf(table).map((places) =>
    seatAtOffset(table, button + places),
  );
  const players = others.filter((seat) => stacks[seat] > 0);
  const empty = others.filter((seat) => stacks[seat] === 0);
  // Seat numbers decide who posts the small blind when neither player has the button.
  if (stacks[button] === 0 && players.length === 2) return seatsOf(table);
  return [
    /** @type {SeatIndex} */ (first),
    ...players.slice(0, 2),
    ...empty,
    ...players.slice(2),
  ];
}

/**
 * @param {unknown} rawReq
 * @returns {{ id: number, state: NLHEState, pressure: import("./state.js").PerSeat<PrizePressure> }}
 */
export function reconstructStateFromRequest(rawReq) {
  const { id, hole, board, actions, tournament, ...table } =
    parseRequest(rawReq);
  const seats = gatherPlayers(table.stacks, table.button);
  const stacks = perSeat({ numSeats: seats.length }, (seat) =>
    at(table.stacks, at(seats, seat)),
  );
  const button = /** @type {SeatIndex} */ (seats.indexOf(table.button));
  const seat = /** @type {SeatIndex} */ (seats.indexOf(table.seat));
  const { holes, paddedBoard } = dealPlaceholderDeck(
    stacks.length,
    seat,
    hole,
    board,
  );
  const state = dealInitialState(button, stacks, holes, paddedBoard);
  for (const action of actions) applyConcreteActionInPlace(state, action);

  if (state.phase.kind !== "active") {
    throw new Error("replayed hand is terminal; no decision needed");
  }
  const { actingSeat } = state.phase;
  if (actingSeat !== seat) {
    throw new Error(
      `expected seat ${table.seat} to act, but engine has seat ${at(seats, actingSeat)}`,
    );
  }
  const expectedBoard = VISIBLE_BOARD_CARDS[state.street];
  if (board.length !== expectedBoard) {
    throw new Error(
      `board length ${board.length} disagrees with replayed street ${state.street} (expected ${expectedBoard})`,
    );
  }
  return { id, state, pressure: prizePressure(stacks, tournament) };
}
