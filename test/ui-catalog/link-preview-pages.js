/**
 * @typedef {import("../../src/shared/page-meta.js").ProfileSummary} ProfileSummary
 * @typedef {import("../../src/shared/hand-preview.js").HandPreview} HandPreview
 * @typedef {{ pathname: string, profile: ProfileSummary, withoutAvatar?: true }} ProfilePage
 * @typedef {{ pathname: string, hand: HandPreview, withoutAvatar?: true }} HandPage
 * @typedef {{ pathname: string, tournament: import("../../src/shared/tournament-preview.js").TournamentPreview, tableName?: string }} TournamentPage
 * @typedef {{ pathname: string, table: import("../../src/backend/table-summary.js").TableSummary }} TablePage
 * @typedef {{ pathname: string, history: import("../../src/backend/table-history-summary.js").TableHistory }} HistoryPage
 */

/** @type {import("../../src/shared/tournament-preview.js").TournamentPreview} */
const FRIDAY_DEEPSTACK = {
  id: "abc123",
  name: "Friday Deepstack",
  ownerName: "Alice",
  status: "running",
  buyIn: 1000,
  prizePool: 18000,
  tableSize: 6,
  speed: "turbo",
  maxRebuys: 2,
  entrants: 12,
  playersLeft: 8,
  lateRegistration: true,
};

/**
 * Every kind of page a link can point at, by the catalog case that shows
 * its link preview. A profile's preview shows its player, and a hand's its
 * biggest winner, with their catalog avatar unless they have none.
 * @type {Record<string, string | ProfilePage | HandPage | TournamentPage | TablePage | HistoryPage>}
 */
export const LINK_PREVIEW_PAGES = {
  "link-preview-home": "/",
  "link-preview-tournaments": "/mtt",
  "link-preview-learn": "/learn",
  "link-preview-preflop-trainer": "/learn/preflop",
  "link-preview-bots": "/learn/bots",
  "link-preview-avatar": "/avatar",
  "link-preview-about": "/about",
  "link-preview-release-notes": "/release-notes",
  "link-preview-cash-table": {
    pathname: "/cash/abc123",
    table: {
      kind: "cash",
      stakes: { small: 25, big: 50 },
      seats: 6,
      players: ["Alice", "Bob", "Carol"],
    },
  },
  "link-preview-sitngo-table": {
    pathname: "/sitngo/abc123",
    table: {
      kind: "sitngo",
      buyIn: 500,
      speed: "turbo",
      seats: 6,
      players: ["Alice", "Bob"],
      playersLeft: 2,
      status: "waiting",
    },
  },
  "link-preview-bots-table": "/learn/bots/abc123",
  "link-preview-tournament": {
    pathname: "/mtt/abc123",
    tournament: FRIDAY_DEEPSTACK,
  },
  "link-preview-tournament-table": {
    pathname: "/mtt/abc123/tables/def456",
    tournament: FRIDAY_DEEPSTACK,
    tableName: "Table 2",
  },
  "link-preview-hand-history": {
    pathname: "/history/abc123",
    history: {
      kind: "cash",
      stakes: { small: 25, big: 50 },
      seats: 6,
      handCount: 42,
      players: ["Alice", "Bob", "Carol", "Dan", "Erin", "Frank", "Grace"],
      startedAt: "2026-12-11T20:00:00.000Z",
    },
  },
  "link-preview-hand": {
    pathname: "/history/abc123/4",
    hand: {
      tableId: "abc123",
      handNumber: 4,
      board: ["Ah", "Kh", "Qh", "5c", "2d"],
      winningCards: ["Ah", "Kh", "Qh", "Jh", "Th"],
      winners: [
        {
          id: "def456",
          name: "Bob",
          won: 1000,
          handRank: "Royal Flush",
          cards: ["Jh", "Th"],
        },
      ],
      shown: [
        { name: "Alice", cards: ["As", "Ad"] },
        { name: "Bob", cards: ["Jh", "Th"] },
      ],
    },
  },
  "link-preview-folded-hand": {
    pathname: "/history/abc123/5",
    withoutAvatar: true,
    hand: {
      tableId: "abc123",
      handNumber: 5,
      board: ["9s", "8c", "3d"],
      winningCards: [],
      winners: [{ id: "ghi789", name: "Carol", won: 150, cards: ["??", "??"] }],
      shown: [],
    },
  },
  "link-preview-player-profile": {
    pathname: "/players/abc123",
    profile: {
      id: "abc123",
      name: "Alice",
      joinedAt: "2026-03-04T10:00:00.000Z",
      totalHands: 1234,
      totalNetWinnings: 52000,
      recentGames: Array.from({ length: 12 }),
    },
  },
  "link-preview-new-player-profile": {
    pathname: "/players/def456",
    withoutAvatar: true,
    profile: {
      id: "def456",
      name: "Bob",
      joinedAt: "2026-12-01T10:00:00.000Z",
      totalHands: 0,
      totalNetWinnings: 0,
      recentGames: [],
    },
  },
  "link-preview-unknown-player-profile": "/players/nobody",
};
