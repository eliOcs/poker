/**
 * Mock game state fixtures for testing the phg-game component
 */

export const mockEmptySeat = {
  empty: true,
  actions: [{ action: "sit", seat: 0 }],
};

export const mockOccupiedSeat = {
  empty: false,
  player: { id: "test-player-123", name: undefined },
  stack: 100000, // $1,000 in cents
  bet: 5000, // $50 in cents
  totalBuyIn: 100000, // $1,000 in cents
  handsPlayed: 0,
  folded: false,
  allIn: false,
  sittingOut: false,
  disconnected: false,
  cards: ["As", "Kh"],
  actions: [{ action: "check" }],
  isCurrentPlayer: true,
  isActing: true,
  lastAction: undefined,
  handResult: undefined,
  handRank: "A High",
};

export const mockFoldedSeat = {
  ...mockOccupiedSeat,
  folded: true,
  // Cards are kept so player can review their hand after folding
  cards: ["As", "Kh"],
  actions: [],
  isActing: false,
};

export const mockAllInSeat = {
  ...mockOccupiedSeat,
  allIn: true,
  stack: 0,
  actions: [],
  isActing: false,
};

export const mockOpponentSeat = {
  ...mockOccupiedSeat,
  player: { id: "opponent-456", name: undefined },
  cards: ["??", "??"],
  isCurrentPlayer: false,
  isActing: false,
  actions: [],
};

export const mockSittingOutSeat = {
  ...mockOccupiedSeat,
  sittingOut: true,
  cards: [],
  actions: [{ action: "sitIn", cost: 5000 }], // $50 in cents
  isActing: false,
};

export const mockDisconnectedSeat = {
  ...mockOccupiedSeat,
  disconnected: true,
  isActing: false,
};

export const mockBustedSeat = {
  ...mockOccupiedSeat,
  stack: 0,
  sittingOut: true,
  bustedPosition: 3,
  cards: [],
  actions: [],
  isActing: false,
};

export const mockOccupiedSeatWithName = {
  ...mockOccupiedSeat,
  player: { id: "test-player-123", name: "Alice" },
};

export function createMockGameState(overrides = {}) {
  const game = {
    running: true,
    button: 0,
    blinds: { ante: 500, small: 2500, big: 5000 }, // $5/$25/$50 in cents
    board: { cards: [] },
    hand: { phase: "waiting", pots: [], currentBet: 0 },
    seats: [
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 0 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
    ],
    rankings: [],
    tickMs: 1000,
    ...overrides,
  };
  game.hand.totalPot =
    game.hand.pots.reduce((sum, pot) => sum + pot, 0) +
    game.seats.reduce((sum, seat) => sum + (seat.empty ? 0 : seat.bet), 0);
  return game;
}

export function createMockGameWithPlayers() {
  return createMockGameState({
    hand: {
      phase: "preflop",
      pots: [7500],
      currentBet: 5000,
      actingSeat: 0,
    }, // $75/$50 in cents
    board: { cards: [] },
    seats: [
      {
        ...mockOccupiedSeat,
        actions: [
          { action: "call", amount: 2500 }, // $25 in cents
          { action: "raise", min: 10000, max: 100000, step: 2500 }, // $100-$1,000 in cents
          { action: "allIn", amount: 100000 }, // $1,000 in cents
          { action: "fold" },
        ],
      },
      mockOpponentSeat,
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
    ],
  });
}

export function createMockGameAtFlop() {
  return createMockGameState({
    hand: { phase: "flop", pots: [20000], currentBet: 0, actingSeat: 0 }, // $200 in cents
    board: {
      cards: ["Ah", "Kd", "Qc"],
    },
    seats: [
      {
        ...mockOccupiedSeat,
        bet: 0,
        actions: [
          { action: "check" },
          { action: "bet", min: 5000, max: 100000, step: 2500 }, // $50-$1,000 in cents
          { action: "allIn", amount: 100000 }, // $1,000 in cents
        ],
      },
      { ...mockOpponentSeat, bet: 0 },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
    ],
  });
}

export function createMockGameWithBuyIn() {
  return createMockGameState({
    seats: [
      {
        empty: false,
        player: { id: "test-player-123" },
        stack: 0,
        bet: 0,
        folded: false,
        allIn: false,
        cards: [],
        actions: [{ action: "buyIn", min: 20, max: 100, bigBlind: 5000 }], // $50 big blind in cents
        isCurrentPlayer: true,
        isActing: false,
        lastAction: undefined,
        handResult: undefined,
        handRank: undefined,
      },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 1 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
    ],
  });
}

export function createMockTournamentGameState(overrides = {}) {
  return createMockGameState({
    tournament: {
      level: 1,
      timeToNextLevel: 900,
      onBreak: false,
      pendingBreak: false,
      winner: undefined,
      buyIn: 500,
      blindLevels: [
        { level: 1, ante: 0, small: 2500, big: 5000 },
        { level: 2, ante: 0, small: 5000, big: 10000 },
      ],
      levelDurationTicks: 20 * 60,
      breakAfterLevels: [],
      breakDurationTicks: 5 * 60,
      durationMinutes: 40,
    },
    ...overrides,
  });
}

export function createMockGameWithWinner(winnerMessage) {
  return createMockGameState({
    hand: { phase: "showdown", pots: [], currentBet: 0 },
    board: {
      cards: ["Ah", "Kd", "Qc", "Js", "Th"],
    },
    winnerMessage,
    seats: [
      {
        ...mockOccupiedSeat,
        bet: 0,
        actions: [],
        handResult: winnerMessage?.amount || 0,
      },
      {
        ...mockOpponentSeat,
        bet: 0,
        handResult: -(winnerMessage?.amount || 0),
      },
      { ...mockEmptySeat, actions: [] },
      { ...mockEmptySeat, actions: [] },
      { ...mockEmptySeat, actions: [] },
      { ...mockEmptySeat, actions: [] },
    ],
  });
}

export function createMockGameWithRankings() {
  return createMockGameState({
    seats: [
      {
        ...mockOccupiedSeat,
        player: { id: "test-player-123", name: "Alice" },
        stack: 120000, // $1,200 in cents
        totalBuyIn: 100000, // $1,000 in cents
        handsPlayed: 50,
      },
      {
        ...mockOpponentSeat,
        player: { id: "opponent-456", name: undefined },
        stack: 80000, // $800 in cents
        totalBuyIn: 100000, // $1,000 in cents
        handsPlayed: 50,
      },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 2 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 3 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 4 }] },
      { ...mockEmptySeat, actions: [{ action: "sit", seat: 5 }] },
    ],
    rankings: [
      {
        seatIndex: 0,
        playerId: "test-player-123",
        playerName: "Alice",
        stack: 120000, // $1,200 in cents
        totalBuyIn: 100000, // $1,000 in cents
        netWinnings: 20000, // $200 in cents
        handsPlayed: 50,
        winRate: 8.0,
      },
      {
        seatIndex: 1,
        playerId: "opponent-456",
        playerName: undefined,
        stack: 80000, // $800 in cents
        totalBuyIn: 100000, // $1,000 in cents
        netWinnings: -20000, // -$200 in cents
        handsPlayed: 50,
        winRate: -8.0,
      },
    ],
  });
}

/**
 * Mock WebSocket class for testing
 */
export class MockWebSocket {
  static instances = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.OPEN;
    this.sent = [];
    this.onmessage = null;
    this.onopen = null;
    this.onclose = null;
    this.onerror = null;
    MockWebSocket.instances.push(this);
  }

  /** @param {string | ArrayBuffer} data - bytes are a binary message */
  send(data) {
    this.sent.push(typeof data === "string" ? JSON.parse(data) : data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
  }

  // Helper to simulate receiving a message
  simulateMessage(data) {
    if (this.onmessage) {
      this.onmessage({ data: JSON.stringify(data) });
    }
  }

  /** @param {Uint8Array} bytes - received as a binary message */
  simulateBinaryMessage(bytes) {
    this.onmessage?.({ data: bytes.slice().buffer });
  }

  // Helper to simulate an unexpected close (e.g. network drop, mobile suspend)
  simulateClose(code = 1006) {
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) {
      this.onclose({ code });
    }
  }

  // Helper to simulate error
  simulateError(error) {
    if (this.onerror) {
      this.onerror(error);
    }
  }
}

// Re-export history fixtures for backward compatibility
export {
  mockHandSummary,
  mockHandSummaryLost,
  mockOhhHand,
  mockOhhHandWithShowdown,
  createMockHandList,
  createMockView,
  createMockReplay,
  mockOhhHandView,
  mockOhhHandWithShowdownView,
} from "./history.js";
