import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "assert";
import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import * as Store from "../../src/backend/store.js";
import { getPlayerProfile } from "../../src/backend/player-profile.js";
import { writeHandToFile } from "../../src/backend/poker/hand-history/io.js";
import { saveGame } from "../../src/backend/poker/saved-game.js";
import * as Game from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import {
  createHand,
  recordHandPlayers,
} from "./player-profile-test-helpers.js";

let testDataDir;

/**
 * Blinds in a hand the small blind folds.
 * @param {string} small
 * @param {string} big
 */
const blinds = (small, big) => [
  { action_number: 1, player_id: small, action: "Post SB", amount: 0.25 },
  { action_number: 2, player_id: big, action: "Post BB", amount: 0.5 },
  { action_number: 3, player_id: small, action: "Fold" },
];

/** @param {string} id */
const wonBy = (id) => [
  { player_id: id, win_amount: 0.75, contributed_rake: 0 },
];

describe("player-profile", function () {
  beforeEach(async function () {
    testDataDir = await createTempDataDir();
    process.env.DATA_DIR = testDataDir;
    Store._reset();
    Store.initialize();
  });

  afterEach(async function () {
    Store.close();
    if (existsSync(testDataDir)) {
      await rm(testDataDir, { recursive: true });
    }
    restoreDataDir();
  });

  it("aggregates hand totals and online status", async function () {
    Store.saveUser({
      id: "player1",
      name: "Alice",
      settings: { volume: 0.75, vibration: true },
    });

    const hand1 = createHand(
      "gamea123",
      1,
      1,
      [
        {
          action_number: 1,
          player_id: "player1",
          action: "Post SB",
          amount: 0.25,
        },
        {
          action_number: 2,
          player_id: "player2",
          action: "Post BB",
          amount: 0.5,
        },
        {
          action_number: 3,
          player_id: "player1",
          action: "Call",
          amount: 0.5,
        },
        { action_number: 4, player_id: "player2", action: "Check" },
      ],
      [{ player_id: "player1", win_amount: 1, contributed_rake: 0 }],
    );
    writeHandToFile("gamea123", hand1);
    recordHandPlayers(hand1, "gamea123");

    const hand2 = createHand(
      "gameb456",
      2,
      0.75,
      [
        {
          action_number: 1,
          player_id: "player1",
          action: "Post SB",
          amount: 0.25,
        },
        {
          action_number: 2,
          player_id: "player2",
          action: "Post BB",
          amount: 0.5,
        },
        { action_number: 3, player_id: "player1", action: "Fold" },
      ],
      [{ player_id: "player2", win_amount: 0.75, contributed_rake: 0 }],
    );
    writeHandToFile("gameb456", hand2);
    recordHandPlayers(hand2, "gameb456");

    const game = Game.create({ seats: 6 });
    game.seats[0] = Seat.occupied({ id: "player1", name: "Alice" }, 1000);
    const games = new Map([[game.id, game]]);

    const profile = await getPlayerProfile(games, "player1", () => undefined);

    assert.ok(profile);
    assert.strictEqual(profile.name, "Alice");
    assert.strictEqual(profile.online, true);
    assert.strictEqual(profile.totalHands, 2);
    assert.strictEqual(profile.totalNetWinnings, 25);
    assert.deepStrictEqual(profile.recentGames, [
      {
        gameId: "gameb456",
        tableId: "gameb456",
        gameType: "cash",
        netWinnings: -25,
        handsPlayed: 1,
        lastPlayedAt: "2026-03-02T12:00:00.000Z",
        lastHandNumber: 2,
      },
      {
        gameId: "gamea123",
        tableId: "gamea123",
        gameType: "cash",
        netWinnings: 50,
        handsPlayed: 1,
        lastPlayedAt: "2026-03-01T12:00:00.000Z",
        lastHandNumber: 1,
      },
    ]);
    assert.match(profile.joinedAt, /^\d{4}-\d{2}-\d{2} /);
    assert.match(profile.lastSeenAt, /^\d{4}-\d{2}-\d{2} /);
  });

  it("counts both an ante and a big blind in cash net winnings", async function () {
    const hand = createHand(
      "ante123",
      1,
      0.85,
      [
        {
          action_number: 1,
          player_id: "player1",
          action: "Post Ante",
          amount: 0.1,
        },
        {
          action_number: 2,
          player_id: "player2",
          action: "Post SB",
          amount: 0.25,
        },
        {
          action_number: 3,
          player_id: "player1",
          action: "Post BB",
          amount: 0.5,
        },
        { action_number: 4, player_id: "player2", action: "Fold" },
      ],
      [{ player_id: "player1", win_amount: 0.85, contributed_rake: 0 }],
    );
    hand.ante_amount = 0.1;
    writeHandToFile("ante123", hand);
    recordHandPlayers(hand, "ante123");

    const profile = await getPlayerProfile(
      new Map(),
      "player1",
      () => undefined,
    );

    assert.ok(profile);
    // $0.85 won - $0.10 ante - $0.50 big blind = $0.25 net.
    assert.strictEqual(profile.totalNetWinnings, 25);
    assert.strictEqual(profile.recentGames[0].netWinnings, 25);
  });

  it("counts only the hands a player was dealt into", async function () {
    const played = createHand(
      "sitout1",
      1,
      0.75,
      blinds("player2", "player1"),
      wonBy("player1"),
    );
    const satOut = createHand(
      "sitout1",
      2,
      0.75,
      blinds("player2", "player3"),
      wonBy("player3"),
    );
    satOut.players = [
      {
        id: "player1",
        seat: 0,
        name: "Alice",
        starting_stack: 10.25,
        is_sitting_out: true,
      },
      { id: "player2", seat: 1, name: "Bob", starting_stack: 9.75 },
      { id: "player3", seat: 2, name: "Carol", starting_stack: 10 },
    ];
    writeHandToFile("sitout1", played);
    writeHandToFile("sitout1", satOut);
    recordHandPlayers(played, "sitout1");
    recordHandPlayers(satOut, "sitout1");

    const profile = await getPlayerProfile(
      new Map(),
      "player1",
      () => undefined,
    );

    assert.ok(profile);
    assert.strictEqual(profile.recentGames[0].handsPlayed, 1);
    assert.strictEqual(profile.recentGames[0].lastHandNumber, 1);
    assert.strictEqual(profile.recentGames[0].netWinnings, 25);
  });

  it("takes the higher-numbered of two hands that started in the same millisecond as the last played", async function () {
    const actions = blinds("player2", "player1");
    const hands = [2, 1, 3].map((number) => ({
      ...createHand("sametime", number, 0.75, actions, wonBy("player1")),
      start_date_utc:
        number === 1 ? "2026-03-01T12:00:00.000Z" : "2026-03-02T12:00:00.000Z",
    }));
    for (const hand of hands) {
      writeHandToFile("sametime", hand);
      recordHandPlayers(hand, "sametime");
    }

    const profile = await getPlayerProfile(
      new Map(),
      "player1",
      () => undefined,
    );

    assert.strictEqual(profile?.recentGames[0].lastHandNumber, 3);
  });

  it("returns undefined when player does not exist", async function () {
    const profile = await getPlayerProfile(
      new Map(),
      "missing",
      () => undefined,
    );
    assert.strictEqual(profile, undefined);
  });

  it("ranks a running Sit & Go by its saved table, not by its chip swings", async function () {
    const tournamentHand = {
      spec_version: "1.4.6",
      site_name: "Pluton Poker",
      game_number: "tour123-1",
      start_date_utc: "2026-03-07T12:00:00.000Z",
      game_type: "Hold'em",
      bet_limit: { bet_type: "NL" },
      table_size: 3,
      dealer_seat: 0,
      small_blind_amount: 25,
      big_blind_amount: 50,
      ante_amount: 0,
      players: [
        { id: "player1", seat: 0, name: null, starting_stack: 5000 },
        { id: "player2", seat: 1, name: null, starting_stack: 5000 },
        { id: "player3", seat: 2, name: null, starting_stack: 5000 },
      ],
      rounds: [
        {
          id: 1,
          street: "Preflop",
          actions: [
            {
              action_number: 1,
              player_id: "player2",
              action: "Post SB",
              amount: 25,
            },
            {
              action_number: 2,
              player_id: "player1",
              action: "Post BB",
              amount: 50,
            },
            { action_number: 3, player_id: "player3", action: "Fold" },
            {
              action_number: 4,
              player_id: "player2",
              action: "Call",
              amount: 50,
            },
            { action_number: 5, player_id: "player1", action: "Check" },
          ],
        },
        {
          id: 2,
          street: "Flop",
          cards: ["2c", "7d", "Jh"],
          actions: [
            {
              action_number: 6,
              player_id: "player2",
              action: "Bet",
              amount: 50,
            },
            { action_number: 7, player_id: "player1", action: "Fold" },
          ],
        },
      ],
      pots: [
        {
          number: 1,
          amount: 150,
          winning_hand: null,
          player_wins: [
            { player_id: "player2", win_amount: 150, contributed_rake: 0 },
          ],
        },
      ],
      tournament: true,
      tournament_info: {
        tournament_number: "tour123",
        name: "Sit & Go",
        start_date_utc: "2026-03-07T12:00:00.000Z",
        currency: "USD",
        buyin_amount: 5,
        fee_amount: 0,
        initial_stack: 5000,
        type: "STT",
        flags: ["SNG"],
        speed: { type: "Semi-Turbo", round_time: 900 },
      },
    };
    writeHandToFile("tour123", tournamentHand);
    recordHandPlayers(tournamentHand, "tour123");
    const sitAndGo = Game.createTournament({ seats: 3, buyIn: 500 });
    sitAndGo.id = "tour123";
    sitAndGo.seats[0] = Seat.occupied({ id: "player1" }, 4900);
    sitAndGo.seats[1] = Seat.occupied({ id: "player2" }, 5100);
    sitAndGo.seats[2] = Seat.occupied({ id: "player3" }, 5000);
    sitAndGo.handNumber = 1;
    saveGame(sitAndGo);

    const profile = await getPlayerProfile(
      new Map(),
      "player1",
      () => undefined,
    );

    assert.ok(profile);
    assert.strictEqual(profile.totalHands, 1);
    assert.strictEqual(profile.totalNetWinnings, -500);
    assert.deepStrictEqual(profile.recentGames, [
      {
        gameId: "tour123",
        tableId: "tour123",
        gameType: "sitngo",
        netWinnings: -500,
        handsPlayed: 1,
        lastPlayedAt: "2026-03-07T12:00:00.000Z",
        lastHandNumber: 1,
      },
    ]);
  });
});
