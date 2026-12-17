/**
 * UI Catalog Test Cases - Game Helper Factories
 *
 * Contains helper functions and factories for creating game test cases.
 * Separated from test-cases.js to keep file sizes under 500 lines.
 */

import { mockEmptySeat } from "/fixtures.js";
import { html } from "lit";
import { renderGameView, renderToastStack } from "/src/frontend/app-render.js";

// === HELPER FACTORIES ===

// Empty seat with no actions (used when player cannot sit)
export const emptySeat = { ...mockEmptySeat, actions: [] };

// Create array of empty seats with no actions
export const emptySeats = (count) => Array(count).fill(emptySeat);

// Create 9 empty seats with sit actions (default table)
export const emptyTableSeats = () =>
  Array.from({ length: 9 }, (_, i) => ({
    ...mockEmptySeat,
    actions: [{ action: "sit", seat: i }],
  }));

// Helper to create a game component with mock data
export function gameView(gameState, appOverrides = {}) {
  const gameKind = gameState.tournament ? "sitngo" : "cash";
  return renderGameView(
    {
      game: gameState,
      gameConnectionStatus: "connected",
      socialAction: undefined,
      tableLog: [],
      user: undefined,
      ...appOverrides,
    },
    { kind: gameKind, tableId: "test123" },
  );
}

// Helper to create an MTT table component with mock data
export function mttTableView(gameState, mttView, appOverrides = {}) {
  return renderGameView(
    {
      game: gameState,
      gameConnectionStatus: "connected",
      socialAction: undefined,
      tableLog: [],
      user: undefined,
      _mttView: mttView,
      ...appOverrides,
    },
    { kind: "mtt_table", tableId: "test123", tournamentId: "t1abc123" },
  );
}

// Helper to show a game with a toast overlay
export function gameViewWithToast(
  gameState,
  toastMessage,
  toastVariant = "error",
) {
  const gameKind = gameState.tournament ? "sitngo" : "cash";
  const app = {
    toasts: [{ message: toastMessage, variant: toastVariant }],
    game: gameState,
    gameConnectionStatus: "connected",
    socialAction: undefined,
    tableLog: [],
    user: undefined,
  };
  return html`${renderToastStack(app, false)}${renderGameView(app, {
    kind: gameKind,
    tableId: "test123",
  })}`;
}

// Base game state factory
export function createGame(overrides = {}) {
  const game = {
    running: true,
    button: 0,
    blinds: { ante: 0, small: 25, big: 50 },
    board: { cards: [] },
    hand: { phase: "waiting", pots: [], currentBet: 0 },
    countdown: undefined,
    winnerMessage: undefined,
    rankings: [],
    tickMs: 1000,
    seats: emptyTableSeats(),
    ...overrides,
  };
  game.hand.totalPot =
    game.hand.pots.reduce((sum, pot) => sum + pot, 0) +
    game.seats.reduce((sum, seat) => sum + (seat.empty ? 0 : seat.bet), 0);
  return game;
}

// Player seat factory
export function createPlayer(name, overrides = {}) {
  return {
    empty: false,
    player: {
      id: `player-${name}`,
      name,
      avatarRevision: "catalog-avatars-v1",
    },
    stack: 1000,
    bet: 0,
    totalBuyIn: 1000,
    handsPlayed: 0,
    folded: false,
    allIn: false,
    sittingOut: false,
    disconnected: false,
    cards: [],
    actions: overrides.isCurrentPlayer
      ? [{ action: "emote" }, { action: "chat" }]
      : [],
    isCurrentPlayer: false,
    isActing: false,
    lastAction: undefined,
    handResult: undefined,
    handRank: undefined,
    ...overrides,
  };
}
