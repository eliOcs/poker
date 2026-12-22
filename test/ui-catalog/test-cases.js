/**
 * UI Catalog Test Cases - Full Game States
 *
 * Each case renders one UI state with mock data.
 */

import { html } from "lit";
import "/src/frontend/index.js";
import "/src/frontend/home.js";
import "/src/frontend/learn.js";
import "/src/frontend/learn-chapter.js";
import "/src/frontend/tournaments.js";
import "/src/frontend/history.js";
import "/src/frontend/player-profile.js";
import "/src/frontend/toasts.js";
import "/src/frontend/app-shell.js";
import {
  renderShellPageView,
  renderToastStack,
} from "/src/frontend/app-render.js";
import { DEFAULT_AVATAR } from "/src/shared/avatar.js";
import "/src/frontend/avatar-maker.js";
import { HISTORY_TEST_CASES } from "./test-cases-history.js";
import { EMAIL_TEST_CASES } from "./test-cases-email.js";
import { LINK_PREVIEW_TEST_CASES } from "./test-cases-link-preview.js";
import {
  emptySeat,
  emptySeats,
  emptyTableSeats,
  gameView,
  gameViewWithToast,
  createGame,
  createPlayer,
} from "./test-cases/game-helpers.js";
import {
  SPECIAL_GAME_TEST_CASES,
  RANKING_MODAL_TEST_CASES,
} from "./test-cases/game-special.js";
import { TABLE_SIZE_TEST_CASES } from "./test-cases/table-sizes.js";
import { BOT_TABLE_TEST_CASES } from "./test-cases/game-bots.js";
import { ACTION_PANEL_TEST_CASES } from "./test-cases/action-panel.js";
import { CHAT_TEST_CASES } from "./test-cases/game-chat.js";
import { MTT_LOBBY_TEST_CASES } from "./test-cases/mtt-lobby.js";

// === GAME TEST CASES ===

function shellPageView(path, page, appState = {}) {
  return renderShellPageView({ path, user: null, ...appState }, page);
}

function avatarMakerView() {
  return html`<phg-app-shell
    path="/avatar"
    .navigationRenderer=${() => ""}
    .content=${html`<phg-avatar-maker></phg-avatar-maker>`}
  ></phg-app-shell>`;
}

const GAME_TEST_CASES = {
  "learn-preflop": () =>
    html`<phg-app-shell
      path="/learn/preflop"
      .content=${html`<phg-learn
        .user=${{
          id: "learn-player",
          name: "Alex",
          settings: { volume: 0.75, vibration: true, avatar: DEFAULT_AVATAR },
        }}
        @open-details=${(event) => {
          event.currentTarget.rangeOpen = true;
        }}
        @close-details=${(event) => {
          event.currentTarget.rangeOpen = false;
        }}
      ></phg-learn>`}
    ></phg-app-shell>`,
  "learn-chapter": () =>
    html`<phg-app-shell
      path="/learn/how-a-hand-works"
      .content=${html`<phg-learn-chapter
        .chapter=${{ slug: "how-a-hand-works" }}
        .user=${{
          id: "learn-player",
          name: "Alex",
          settings: { volume: 0.75, vibration: true, avatar: DEFAULT_AVATAR },
        }}
      ></phg-learn-chapter>`}
    ></phg-app-shell>`,
  // === AVATAR MAKER ===
  "avatar-maker": avatarMakerView,
  "avatar-maker-sparkle-eyes": avatarMakerView,
  "avatar-maker-eyebrows": avatarMakerView,
  "avatar-maker-nose": avatarMakerView,
  "avatar-maker-mouth": avatarMakerView,
  "avatar-maker-ears": avatarMakerView,
  "avatar-maker-hair": avatarMakerView,
  "avatar-maker-facial-hair": avatarMakerView,
  "avatar-maker-clothes": avatarMakerView,
  "avatar-maker-turn-toast": () => {
    // The turn toast stays on top of any other toast.
    const app = {
      path: "/avatar",
      user: null,
      toasts: [{ message: "Unable to save settings", variant: "error" }],
      _activeGamePath: "/cash/test123",
      game: createGame({
        hand: {
          phase: "preflop",
          pots: [],
          currentBet: 0,
          actingSeat: 0,
        },
        seats: [createPlayer("You", { isCurrentPlayer: true }), emptySeat],
      }),
    };
    return html`${renderToastStack(app, true)}${renderShellPageView(
      app,
      "avatar",
    )}`;
  },

  // === LANDING PAGE ===
  "landing-page": () => shellPageView("/", "home"),

  "sitngo-creation-speed-tooltip": () => shellPageView("/", "home"),

  "tournaments-page": () => shellPageView("/mtt", "tournaments"),

  "tournaments-speed-tooltip": () => shellPageView("/mtt", "tournaments"),

  "player-profile-summary": () =>
    shellPageView("/players/lz1abc12x9k2", "player_profile", {
      _playerProfileTask: {
        value: {
          id: "lz1abc12x9k2",
          name: "Cañas y tapas",
          avatarRevision: "catalog-avatar",
          online: false,
          lastSeenAt: "2026-03-05T18:42:00.000Z",
          joinedAt: "2025-11-14T20:15:00.000Z",
          totalNetWinnings: 184250,
          totalHands: 1328,
          recentGames: [
            {
              gameId: "mmgkhas5af01",
              tableId: "mmgkhas5af01",
              gameType: "sitngo",
              netWinnings: -500,
              handsPlayed: 17,
              lastPlayedAt: "2026-03-06T22:13:00.000Z",
              lastHandNumber: 17,
            },
            {
              gameId: "mmgkb7da7fa2",
              tableId: "mmgkb7da7fa2",
              gameType: "cash",
              netWinnings: 4825,
              handsPlayed: 42,
              lastPlayedAt: "2026-03-05T19:42:00.000Z",
              lastHandNumber: 42,
            },
            {
              gameId: "mmgkbe5a1234",
              tableId: "mmgkbe5a1234",
              gameType: "cash",
              netWinnings: -1375,
              handsPlayed: 9,
              lastPlayedAt: "2026-03-04T21:08:00.000Z",
              lastHandNumber: 9,
            },
          ],
        },
      },
    }),

  // === LOBBY STATES ===
  "game-empty-table": () => gameView(createGame()),

  "game-waiting-for-players": () =>
    gameView(
      createGame({
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 5000,
            actions: [{ action: "emote" }, { action: "chat" }],
          }),
          ...emptyTableSeats().slice(1),
        ],
      }),
    ),

  "game-ready-to-start": () =>
    gameView(
      createGame({
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 5000,
            actions: [
              { action: "emote" },
              { action: "chat" },
              { action: "start" },
            ],
          }),
          ...emptySeats(2),
          createPlayer("Alice", { stack: 3000 }),
          ...emptySeats(5),
        ],
      }),
    ),

  "game-countdown": () =>
    gameView(
      createGame({
        countdown: 60,
        button: 2,
        seats: [
          ...emptySeats(2),
          createPlayer("You", { isCurrentPlayer: true, stack: 5000 }),
          ...emptySeats(2),
          createPlayer("Alice", { stack: 3000 }),
          ...emptySeats(3),
        ],
      }),
    ),

  // === PREFLOP STATES ===
  "game-preflop-your-turn": () =>
    gameView(
      createGame({
        button: 1,
        hand: {
          phase: "preflop",
          pots: [75],
          currentBet: 50,
          actingSeat: 0,
        },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            isActing: true,
            stack: 4950,
            cards: ["As", "Ks"],
            actions: [
              { action: "fold" },
              { action: "call", amount: 50 },
              { action: "raise", min: 100, max: 5000, step: 25 },
            ],
            handRank: "A High",
          }),
          createPlayer("Alice", {
            stack: 2975,
            bet: 25,
            cards: ["??", "??"],
          }),
          createPlayer("Bob", {
            stack: 2950,
            bet: 50,
            cards: ["??", "??"],
          }),
          ...emptySeats(6),
        ],
      }),
    ),

  "game-preflop-waiting": () =>
    gameView(
      createGame({
        button: 0,
        hand: {
          phase: "preflop",
          pots: [125],
          currentBet: 50,
          actingSeat: 2,
        },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 4950,
            bet: 50,
            cards: ["Qh", "Jh"],
            lastAction: "call",
            handRank: "Q High",
            actions: [
              { action: "preAction", callAmount: 0 },
              { action: "emote" },
              { action: "chat" },
            ],
          }),
          createPlayer("Alice", {
            stack: 2975,
            bet: 25,
            cards: ["??", "??"],
          }),
          createPlayer("Bob", {
            isActing: true,
            stack: 2950,
            bet: 50,
            cards: ["??", "??"],
          }),
          ...emptySeats(6),
        ],
      }),
    ),

  // === FLOP STATES ===
  "game-flop-check-or-bet": () =>
    gameView(
      createGame({
        button: 0,
        hand: {
          phase: "flop",
          pots: [150],
          currentBet: 0,
          actingSeat: 0,
        },
        board: { cards: ["Ah", "Kd", "7c"] },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            isActing: true,
            stack: 4950,
            cards: ["As", "Ks"],
            actions: [
              { action: "check" },
              { action: "bet", min: 50, max: 4950, step: 25 },
            ],
            handRank: "Two Pair, Aces and Kings",
          }),
          createPlayer("Alice", { stack: 2950, cards: ["??", "??"] }),
          ...emptySeats(7),
        ],
      }),
    ),

  "game-flop-facing-bet": () =>
    gameView(
      createGame({
        button: 1,
        hand: {
          phase: "flop",
          pots: [350],
          currentBet: 200,
          actingSeat: 0,
        },
        board: { cards: ["Th", "Jh", "3c"] },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            isActing: true,
            stack: 4800,
            cards: ["Qh", "9h"],
            actions: [
              { action: "fold" },
              { action: "call", amount: 200 },
              { action: "raise", min: 400, max: 4800, step: 25 },
            ],
            handRank: "Flush Draw",
          }),
          createPlayer("Alice", {
            stack: 2800,
            bet: 200,
            cards: ["??", "??"],
            lastAction: "bet",
          }),
          ...emptySeats(7),
        ],
      }),
    ),

  // === TURN STATES ===
  "game-turn": () =>
    gameView(
      createGame({
        button: 0,
        hand: {
          phase: "turn",
          pots: [600],
          currentBet: 0,
          actingSeat: 1,
        },
        board: { cards: ["Ah", "Kd", "7c", "2s"] },
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 4700,
            cards: ["As", "Qs"],
            handRank: "Pair of Aces",
            handName: "pair",
            actions: [
              { action: "preAction", callAmount: 0 },
              { action: "emote" },
              { action: "chat" },
            ],
          }),
          createPlayer("Alice", {
            isActing: true,
            stack: 2700,
            cards: ["??", "??"],
          }),
          ...emptySeats(7),
        ],
      }),
    ),

  // === BUY-IN STATE ===
  "game-buy-in": () =>
    gameView(
      createGame({
        seats: [
          emptySeat,
          createPlayer("Alice", { stack: 3000 }),
          ...emptySeats(2),
          {
            empty: false,
            player: { id: "you", name: undefined },
            stack: 0,
            bet: 0,
            totalBuyIn: 0,
            handsPlayed: 0,
            folded: false,
            allIn: false,
            sittingOut: false,
            disconnected: false,
            cards: [],
            actions: [
              { action: "emote" },
              { action: "chat" },
              { action: "buyIn", min: 20, max: 100, bigBlind: 50 },
            ],
            isCurrentPlayer: true,
            isActing: false,
            lastAction: undefined,
            handResult: undefined,
            handRank: undefined,
          },
          ...emptySeats(4),
        ],
      }),
    ),

  // === ERROR STATES ===
  "game-error": () =>
    gameViewWithToast(
      createGame({
        seats: [
          createPlayer("You", { isCurrentPlayer: true, stack: 5000 }),
          ...emptySeats(3),
          createPlayer("Alice", { stack: 3000 }),
          ...emptySeats(4),
        ],
      }),
      "Insufficient funds to make that bet",
    ),

  // === MODAL STATES ===
  "game-settings-modal": () =>
    gameView(
      createGame({
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 5000,
          }),
          createPlayer("Alice", { stack: 3000 }),
          ...emptySeats(7),
        ],
      }),
      {
        user: {
          id: "player-you",
          name: "You",
          settings: { volume: 0.75, vibration: true },
        },
        _modal: "settings",
        _settingsName: "You",
        _settingsVolume: 0.75,
        _settingsVibration: true,
        _settingsAmountDisplay: "default",
        _settingsAvatar: undefined,
      },
    ),
  "game-sign-up-modal": () =>
    gameView(
      createGame({
        seats: [
          createPlayer("You", {
            isCurrentPlayer: true,
            stack: 5000,
          }),
          createPlayer("Alice", { stack: 3000 }),
          ...emptySeats(7),
        ],
      }),
      {
        user: { id: "player-you", name: "You", settings: {} },
        _modal: "sign-up",
      },
    ),
};

export const TEST_CASES = {
  ...GAME_TEST_CASES,
  "game-amounts-bb": GAME_TEST_CASES["game-flop-facing-bet"],
  ...SPECIAL_GAME_TEST_CASES,
  ...RANKING_MODAL_TEST_CASES,
  "game-rankings-modal-tooltip":
    RANKING_MODAL_TEST_CASES["game-rankings-modal"],
  "game-hand-rankings-modal": GAME_TEST_CASES["game-turn"],
  ...TABLE_SIZE_TEST_CASES,
  ...BOT_TABLE_TEST_CASES,
  ...ACTION_PANEL_TEST_CASES,
  ...CHAT_TEST_CASES,
  ...EMAIL_TEST_CASES,
  ...LINK_PREVIEW_TEST_CASES,
  ...HISTORY_TEST_CASES,
  ...MTT_LOBBY_TEST_CASES,
};
