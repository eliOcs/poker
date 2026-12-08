/**
 * UI Catalog Test Cases - Action Panel States
 *
 * Covers all distinct action panel rendering states.
 * Separated from test-cases.js to keep file sizes under 500 lines.
 */

import {
  emptySeats,
  gameView,
  mttTableView,
  createGame,
  createPlayer,
} from "./game-helpers.js";

// A running MTT table watched by someone without a seat at it
function spectatedMttTable() {
  return createGame({
    tournament: { level: 3, timeToNextLevel: 240, onBreak: false },
    button: 0,
    hand: {
      phase: "flop",
      collectedPot: 300,
      currentBet: 100,
      actingSeat: 1,
    },
    board: { cards: ["Jh", "Td", "5c"] },
    seats: [
      createPlayer("Alice", {
        stack: 2900,
        bet: 100,
        cards: ["??", "??"],
        lastAction: "Bet $100",
      }),
      createPlayer("Bob", {
        isActing: true,
        stack: 3100,
        cards: ["??", "??"],
      }),
      createPlayer("Carol", { stack: 2500, cards: ["??", "??"] }),
      ...emptySeats(6),
    ],
  });
}

/** @param {boolean} canRegister */
function runningMtt(canRegister) {
  return {
    status: "running",
    tables: [],
    currentPlayer: { isOwner: false, status: "not_registered" },
    actions: {
      canRegister,
      canUnregister: false,
      canStart: false,
      canRename: false,
    },
  };
}

export const ACTION_PANEL_TEST_CASES = {
  // Raise where max equals current value — shows "All-In" button
  "action-all-in": () =>
    gameView(
      createGame({
        button: 1,
        hand: {
          phase: "river",
          collectedPot: 4000,
          currentBet: 2000,
          actingSeat: 0,
        },
        board: { cards: ["Ah", "Kd", "7c", "3s", "Jh"] },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            isActing: true,
            stack: 500,
            cards: ["Qh", "Jd"],
            actions: [
              { action: "fold" },
              { action: "call", amount: 500 },
              { action: "raise", min: 500, max: 500, step: 25 },
            ],
            handRank: "Pair of Jacks",
          }),
          createPlayer("Alice", {
            stack: 1500,
            bet: 2000,
            cards: ["??", "??"],
            lastAction: "Bet $2000",
          }),
          ...emptySeats(7),
        ],
      }),
    ),

  // Only fold + call (no raise) — call is all-in, simple action buttons
  "action-fold-or-all-in": () =>
    gameView(
      createGame({
        button: 1,
        hand: {
          phase: "river",
          collectedPot: 3000,
          currentBet: 1500,
          actingSeat: 0,
        },
        board: { cards: ["Ah", "Kd", "7c", "3s", "Jh"] },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            isActing: true,
            stack: 200,
            cards: ["9h", "9d"],
            actions: [
              { action: "fold" },
              { action: "call", amount: 200, allIn: true },
            ],
            handRank: "Pair of Nines",
          }),
          createPlayer("Alice", {
            stack: 2800,
            bet: 1500,
            cards: ["??", "??"],
            lastAction: "Bet $1500",
          }),
          ...emptySeats(7),
        ],
      }),
    ),

  // Emote + Call Clock actions (waiting with clock available)
  "action-emote-and-clock": () =>
    gameView(
      createGame({
        button: 0,
        hand: {
          phase: "flop",
          collectedPot: 300,
          currentBet: 100,
          actingSeat: 1,
        },
        board: { cards: ["Jh", "Td", "5c"] },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 4900,
            bet: 100,
            cards: ["As", "Ks"],
            lastAction: "Call $100",
            handRank: "A High",
            actions: [
              { action: "callClock" },
              { action: "preAction", callAmount: 0 },
              { action: "emote" },
              { action: "chat" },
            ],
          }),
          createPlayer("Alice", {
            isActing: true,
            stack: 2800,
            bet: 100,
            cards: ["??", "??"],
          }),
          ...emptySeats(7),
        ],
      }),
    ),

  // Show card actions with card visuals
  "action-show-cards": () =>
    gameView(
      createGame({
        button: 0,
        hand: {
          phase: "river",
          collectedPot: 1200,
          currentBet: 0,
          actingSeat: 1,
        },
        board: { cards: ["Ah", "Kd", "7c", "3s", "Jh"] },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            folded: true,
            stack: 4700,
            cards: ["Qs", "Jd"],
            handRank: "Pair of Jacks",
            actions: [
              { action: "emote" },
              { action: "chat" },
              { action: "callClock" },
              { action: "muck" },
              { action: "showCard1", cards: ["Qs"] },
              { action: "showCard2", cards: ["Jd"] },
              { action: "showBothCards", cards: ["Qs", "Jd"] },
            ],
          }),
          createPlayer("Alice", {
            isActing: true,
            stack: 2400,
            cards: ["??", "??"],
          }),
          createPlayer("Bob", {
            stack: 2300,
            cards: ["??", "??"],
            lastAction: "Check",
          }),
          ...emptySeats(6),
        ],
      }),
    ),

  // Tournament winner — "You've won!"
  "action-tournament-winner": () =>
    gameView(
      createGame({
        tournament: { level: 5, timeToNextLevel: 0, onBreak: false, winner: 0 },
        hand: {
          phase: "showdown",
          collectedPot: 0,
          currentBet: 0,
        },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 15000,
          }),
          ...emptySeats(8),
        ],
      }),
    ),

  // Pre-action: Fold and Call toggles — there is a bet, Fold is active
  "action-pre-fold-and-call": () =>
    gameView(
      createGame({
        button: 0,
        hand: {
          phase: "flop",
          collectedPot: 350,
          currentBet: 200,
          actingSeat: 2,
        },
        board: { cards: ["Jh", "Td", "5c"] },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 4900,
            bet: 0,
            cards: ["As", "Ks"],
            handRank: "A High",
            preAction: { type: "checkFold", amount: null },
            actions: [
              { action: "preAction", callAmount: 200 },
              { action: "emote" },
              { action: "chat" },
            ],
          }),
          createPlayer("Alice", {
            stack: 2700,
            bet: 200,
            cards: ["??", "??"],
            lastAction: "Bet $200",
          }),
          createPlayer("Bob", {
            isActing: true,
            stack: 2800,
            cards: ["??", "??"],
          }),
          ...emptySeats(6),
        ],
      }),
    ),

  // Tournament busted — "You finished in Xth place"
  "action-tournament-busted": () =>
    gameView(
      createGame({
        tournament: { level: 5, timeToNextLevel: 0, onBreak: false },
        hand: {
          phase: "showdown",
          collectedPot: 0,
          currentBet: 0,
        },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 0,
            bustedPosition: 3,
          }),
          createPlayer("Alice", { stack: 8000, cards: ["??", "??"] }),
          createPlayer("Bob", { stack: 7000, cards: ["??", "??"] }),
          ...emptySeats(6),
        ],
      }),
    ),

  // Spectator signed in on this device — "Watching"
  "action-spectating": () =>
    mttTableView(spectatedMttTable(), runningMtt(false), {
      user: { email: "player@example.com", settings: {} },
    }),

  // Guest spectator, possibly seated from another device — offer sign-in
  "action-spectating-guest": () =>
    mttTableView(spectatedMttTable(), runningMtt(false)),

  // Guest spectator while late registration is open — sign in or register
  "action-spectating-guest-late-register": () =>
    mttTableView(spectatedMttTable(), runningMtt(true)),
};
