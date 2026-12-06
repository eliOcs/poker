import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { recoverGameFromHistory } from "../../../src/backend/poker/recovery.js";
import * as Game from "../../../src/backend/poker/game.js";
import { computeRankings } from "../../../src/backend/poker/ranking.js";
import { createTempDataDir, restoreDataDir } from "../temp-data-dir.js";
import { seatView, spectatorView } from "./test-helpers.js";
import { finishedSummary } from "../finished-summary.js";

let testDataDir;

/**
 * @param {string} gameId
 * @param {object[]} hands
 * @param {string} [trailing]
 */
async function writeOHH(gameId, hands, trailing = "") {
  const content =
    hands.map((hand) => JSON.stringify({ ohh: hand })).join("\n\n") +
    "\n\n" +
    trailing;
  await writeFile(`${testDataDir}/${gameId}.ohh`, content, "utf8");
}

describe("game recovery", () => {
  beforeEach(async () => {
    testDataDir = await createTempDataDir();
    process.env.DATA_DIR = testDataDir;
    await mkdir(testDataDir, { recursive: true });
  });

  afterEach(async () => {
    restoreDataDir();
    if (existsSync(testDataDir)) {
      await rm(testDataDir, { recursive: true, force: true });
    }
  });

  it("rebuilds a cash game from hand history", async () => {
    const gameId = "cashrecover1";
    await writeOHH(gameId, [
      {
        game_number: `${gameId}-1`,
        table_size: 6,
        dealer_seat: 1,
        small_blind_amount: 1,
        big_blind_amount: 2,
        ante_amount: 0,
        players: [
          { id: "p1", seat: 1, name: "Alice", starting_stack: 100 },
          { id: "p2", seat: 2, name: "Bob", starting_stack: 100 },
        ],
        rounds: [
          {
            id: 0,
            street: "Preflop",
            actions: [
              {
                action_number: 1,
                player_id: "p1",
                action: "Post SB",
                amount: 1,
              },
              {
                action_number: 2,
                player_id: "p2",
                action: "Post BB",
                amount: 2,
              },
              { action_number: 3, player_id: "p1", action: "Call", amount: 2 },
              { action_number: 4, player_id: "p2", action: "Check" },
            ],
          },
        ],
        pots: [
          {
            number: 0,
            amount: 4,
            player_wins: [
              { player_id: "p2", win_amount: 4, contributed_rake: 0 },
            ],
          },
        ],
      },
      {
        game_number: `${gameId}-2`,
        table_size: 6,
        dealer_seat: 2,
        small_blind_amount: 1,
        big_blind_amount: 2,
        ante_amount: 0,
        players: [
          { id: "p1", seat: 1, name: "Alice", starting_stack: 98 },
          { id: "p2", seat: 2, name: "Bob", starting_stack: 102 },
        ],
        rounds: [
          {
            id: 0,
            street: "Preflop",
            actions: [
              {
                action_number: 1,
                player_id: "p2",
                action: "Post SB",
                amount: 1,
              },
              {
                action_number: 2,
                player_id: "p1",
                action: "Post BB",
                amount: 2,
              },
              { action_number: 3, player_id: "p2", action: "Fold" },
            ],
          },
        ],
        pots: [
          {
            number: 0,
            amount: 3,
            player_wins: [
              { player_id: "p1", win_amount: 3, contributed_rake: 0 },
            ],
          },
        ],
      },
    ]);

    const game = await recoverGameFromHistory(gameId);

    assert.ok(game);
    assert.equal(game.id, gameId);
    assert.equal(spectatorView(game).handNumber, 2);
    assert.equal(spectatorView(game).tournament, undefined);
    assert.equal(spectatorView(game).blinds.small, 100);
    assert.equal(spectatorView(game).blinds.big, 200);
    assert.equal(spectatorView(game).button, 1);

    assert.equal(seatView(game, 0).empty, false);
    assert.equal(seatView(game, 1).empty, false);

    const seat1 =
      /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
        game.seats[0]
      );
    const seat2 =
      /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
        game.seats[1]
      );

    assert.equal(seat1.stack, 9900);
    assert.equal(seat2.stack, 10100);
    assert.equal(seat1.totalBuyIn, 10000);
    assert.equal(seat2.totalBuyIn, 10000);
    assert.equal(seat1.handsPlayed, 2);
    assert.equal(seat2.handsPlayed, 2);
    assert.equal(seat1.disconnected, true);
    assert.equal(seat2.disconnected, true);

    Game.startHand(game);

    assert.equal(spectatorView(game).handNumber, 3);
    assert.equal(spectatorView(game).button, 0);
  });

  /**
   * @param {number} sb
   * @param {number} bb
   */
  function makeFoldedPreflop(sb, bb) {
    const pot = sb + bb;
    return {
      rounds: [
        {
          id: 0,
          street: "Preflop",
          actions: [
            {
              action_number: 1,
              player_id: "p1",
              action: "Post SB",
              amount: sb,
            },
            {
              action_number: 2,
              player_id: "p2",
              action: "Post BB",
              amount: bb,
            },
            { action_number: 3, player_id: "p1", action: "Fold" },
          ],
        },
      ],
      pots: [
        {
          number: 0,
          amount: pot,
          player_wins: [
            { player_id: "p2", win_amount: pot, contributed_rake: 0 },
          ],
        },
      ],
    };
  }

  it("ignores malformed trailing OHH data", async () => {
    const gameId = "cashrecover2";
    await writeOHH(
      gameId,
      [
        {
          game_number: `${gameId}-1`,
          table_size: 2,
          dealer_seat: 1,
          small_blind_amount: 0.5,
          big_blind_amount: 1,
          ante_amount: 0,
          players: [
            { id: "p1", seat: 1, name: "Alice", starting_stack: 20 },
            { id: "p2", seat: 2, name: "Bob", starting_stack: 20 },
          ],
          ...makeFoldedPreflop(0.5, 1),
        },
      ],
      '{"ohh":',
    );

    const game = await recoverGameFromHistory(gameId);

    assert.ok(game);
    assert.equal(spectatorView(game).handNumber, 1);
    assert.equal(spectatorView(game).blinds.big, 100);
    assert.equal(seatView(game, 0).empty, false);
    assert.equal(seatView(game, 1).empty, false);
    const seat1 =
      /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
        game.seats[0]
      );
    const seat2 =
      /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
        game.seats[1]
      );
    assert.equal(seat1.disconnected, true);
    assert.equal(seat2.disconnected, true);
  });

  it("seats a player who sat out of the hands, sitting out with their chips", async () => {
    const gameId = "cashrecover-sitout";
    await writeOHH(gameId, [
      {
        game_number: `${gameId}-1`,
        table_size: 6,
        dealer_seat: 1,
        small_blind_amount: 1,
        big_blind_amount: 2,
        ante_amount: 0,
        players: [
          { id: "p1", seat: 1, name: "Alice", starting_stack: 100 },
          { id: "p2", seat: 2, name: "Bob", starting_stack: 100 },
          {
            id: "p3",
            seat: 3,
            name: "Carol",
            starting_stack: 50,
            is_sitting_out: true,
          },
        ],
        ...makeFoldedPreflop(1, 2),
      },
    ]);

    const game = await recoverGameFromHistory(gameId);

    assert.ok(game);
    const carol = seatView(game, 2);
    assert.ok(!carol.empty);
    assert.equal(carol.sittingOut, true);
    assert.equal(carol.stack, 5000);
    assert.deepEqual(
      computeRankings(game).map(({ playerId, handsPlayed }) => [
        playerId,
        handsPlayed,
      ]),
      [
        ["p2", 1],
        ["p3", 0],
        ["p1", 1],
      ],
    );
  });

  it("rebuilds tournament metadata and winner from OTS", async () => {
    const gameId = "tourrecover1";
    await writeOHH(gameId, [
      {
        game_number: `${gameId}-1`,
        table_size: 6,
        dealer_seat: 1,
        small_blind_amount: 50,
        big_blind_amount: 100,
        ante_amount: 0,
        tournament: true,
        tournament_info: {
          tournament_number: gameId,
          name: "Sit & Go",
          start_date_utc: "2026-02-07T08:00:00.000Z",
          currency: "USD",
          buyin_amount: 10,
          fee_amount: 0,
          initial_stack: 5000,
          type: "SnG",
          speed: { type: "Normal", round_time: 15 },
        },
        players: [
          { id: "p1", seat: 1, name: "Alice", starting_stack: 5000 },
          { id: "p2", seat: 2, name: "Bob", starting_stack: 5000 },
        ],
        rounds: [
          {
            id: 0,
            street: "Preflop",
            actions: [
              {
                action_number: 1,
                player_id: "p1",
                action: "Post SB",
                amount: 50,
              },
              {
                action_number: 2,
                player_id: "p2",
                action: "Post BB",
                amount: 100,
              },
              {
                action_number: 3,
                player_id: "p1",
                action: "Raise",
                amount: 200,
              },
              { action_number: 4, player_id: "p2", action: "Fold" },
            ],
          },
        ],
        pots: [
          {
            number: 0,
            amount: 300,
            player_wins: [
              { player_id: "p1", win_amount: 300, contributed_rake: 0 },
            ],
          },
        ],
      },
    ]);

    await writeFile(
      `${testDataDir}/${gameId}.ots`,
      JSON.stringify(
        {
          ots: {
            ...finishedSummary(gameId),
            buyin_amount: 10,
            start_date_utc: "2026-02-07T08:00:00.000Z",
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const game = await recoverGameFromHistory(gameId);
    assert.ok(game);
    assert.equal(spectatorView(game).tournament.buyIn, 1000);
    assert.equal(game.tournament.initialStack, 500000);
    assert.equal(game.tournament.startTime, "2026-02-07T08:00:00.000Z");
    assert.equal(spectatorView(game).tournament.durationMinutes, 180);
    assert.equal(spectatorView(game).tournament.level, 2);
    assert.equal(spectatorView(game).tournament.winner, 0);
    assert.equal(spectatorView(game).button, 0);

    const seat1 =
      /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
        game.seats[0]
      );
    const seat2 =
      /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
        game.seats[1]
      );
    assert.equal(seat1.stack, 510000);
    assert.equal(seat2.stack, 490000);
    assert.equal(seat1.disconnected, true);
    assert.equal(seat2.disconnected, true);
  });

  it("advances a recovered tournament button once at the next hand start", async () => {
    const gameId = "tourrecover2";
    await writeOHH(gameId, [
      {
        game_number: `${gameId}-1`,
        table_size: 6,
        dealer_seat: 1,
        small_blind_amount: 50,
        big_blind_amount: 100,
        ante_amount: 0,
        tournament: true,
        tournament_info: {
          tournament_number: gameId,
          name: "Sit & Go",
          start_date_utc: "2026-02-07T08:00:00.000Z",
          currency: "USD",
          buyin_amount: 10,
          fee_amount: 0,
          initial_stack: 5000,
          type: "SnG",
          speed: { type: "Semi-Turbo", round_time: 15 },
        },
        players: [
          { id: "p1", seat: 1, name: "Alice", starting_stack: 5000 },
          { id: "p2", seat: 2, name: "Bob", starting_stack: 5000 },
        ],
        ...makeFoldedPreflop(50, 100),
      },
    ]);

    const game = await recoverGameFromHistory(gameId);

    assert.ok(game);
    assert.equal(spectatorView(game).button, 0);

    Game.startHand(game);

    assert.equal(spectatorView(game).handNumber, 2);
    assert.equal(spectatorView(game).button, 1);
  });

  it("rejects an unsupported structured Sit & Go speed", async () => {
    const gameId = "tourrecover3";
    await writeOHH(gameId, [
      {
        game_number: `${gameId}-1`,
        table_size: 2,
        dealer_seat: 1,
        small_blind_amount: 25,
        big_blind_amount: 50,
        ante_amount: 0,
        tournament: true,
        tournament_info: {
          tournament_number: gameId,
          name: "Sit & Go",
          start_date_utc: "2026-02-07T08:00:00.000Z",
          currency: "USD",
          buyin_amount: 10,
          fee_amount: 0,
          initial_stack: 5000,
          type: "SnG",
          speed: { type: "Unknown", round_time: 15 },
        },
        players: [
          { id: "p1", seat: 1, name: "Alice", starting_stack: 5000 },
          { id: "p2", seat: 2, name: "Bob", starting_stack: 5000 },
        ],
        ...makeFoldedPreflop(25, 50),
      },
    ]);

    await assert.rejects(
      () => recoverGameFromHistory(gameId),
      /unsupported Sit & Go speed: Unknown/,
    );
  });

  it("refuses a history with a malformed entry before its last", async () => {
    await writeOHH("corrupt", [], '{"ohh":\n\n{"ohh":{}}');

    await assert.rejects(() => recoverGameFromHistory("corrupt"), SyntaxError);
  });

  it("refuses a malformed last entry that was written whole", async () => {
    await writeOHH("corrupt", [], '{"ohh":\n\n');

    await assert.rejects(() => recoverGameFromHistory("corrupt"), SyntaxError);
  });

  it("refuses a history entry that holds no hand", async () => {
    await writeOHH("nohand", [], '{"note":"not a hand"}');

    await assert.rejects(
      () => recoverGameFromHistory("nohand"),
      /invalid hand/,
    );
  });

  it("refuses a history holding a hand without its number", async () => {
    await writeOHH("nonumber", [{ table_size: 2 }]);

    await assert.rejects(
      () => recoverGameFromHistory("nonumber"),
      /invalid game_number/,
    );
  });

  it("returns undefined when no hand history exists", async () => {
    const game = await recoverGameFromHistory("doesnotexist");
    assert.equal(game, null);
  });
});
