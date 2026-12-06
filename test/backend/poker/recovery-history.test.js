import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { rm, writeFile } from "node:fs/promises";
import { recoverGameFromHistory } from "../../../src/backend/poker/recovery.js";
import * as Game from "../../../src/backend/poker/game.js";
import { createTempDataDir, restoreDataDir } from "../temp-data-dir.js";
import { rankingOf, seatView, spectatorView } from "./test-helpers.js";

/** @type {string} */
let dataDir;

/**
 * A hand the small blind folds to the big blind.
 * @param {number} number
 * @param {{ id: string, seat: number, stack?: number }[]} players - small blind first
 * @param {{ sb?: number, bb?: number, tournament_info?: object, tournament?: boolean }} [options]
 */
function foldedHand(number, players, options = {}) {
  const { sb = 1, bb = 2, ...tournament } = options;
  const [small, big] = players;
  return {
    hand_number: number,
    table_size: 6,
    dealer_seat: small?.seat,
    small_blind_amount: sb,
    big_blind_amount: bb,
    ante_amount: 0,
    ...tournament,
    players: players.map(({ id, seat, stack = 100 }) => ({
      id,
      seat,
      name: id,
      starting_stack: stack,
      is_sitting_out: false,
    })),
    rounds: [
      {
        id: 0,
        street: "Preflop",
        actions: [
          {
            action_number: 1,
            player_id: small?.id,
            action: "Post SB",
            amount: sb,
          },
          {
            action_number: 2,
            player_id: big?.id,
            action: "Post BB",
            amount: bb,
          },
          { action_number: 3, player_id: small?.id, action: "Fold" },
        ],
      },
    ],
    pots: [
      {
        number: 0,
        amount: sb + bb,
        player_wins: [
          { player_id: big?.id, win_amount: sb + bb, contributed_rake: 0 },
        ],
      },
    ],
  };
}

/**
 * @param {string} type
 * @param {number} roundTime
 */
function sitAndGoInfo(type, roundTime) {
  return {
    tournament_number: "sng",
    name: "Sit & Go",
    start_date_utc: "2026-02-07T08:00:00.000Z",
    currency: "USD",
    buyin_amount: 10,
    fee_amount: 0,
    initial_stack: 5000,
    type: "SnG",
    speed: { type, round_time: roundTime },
  };
}

/**
 * @param {string} gameId
 * @param {object[]} hands
 */
async function recover(gameId, hands) {
  const content = hands
    .map((hand, index) =>
      JSON.stringify({
        ohh: { ...hand, game_number: `${gameId}-${index + 1}` },
      }),
    )
    .join("\n\n");
  await writeFile(`${dataDir}/${gameId}.ohh`, `${content}\n\n`, "utf8");
  return recoverGameFromHistory(gameId);
}

/** @param {import('../../../src/backend/poker/game.js').Game} game */
function seatedPlayers(game) {
  return game.seats.map((_, seat) => seatView(game, seat).player?.id);
}

describe("game recovery from hand history", () => {
  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
  });

  afterEach(async () => {
    restoreDataDir();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("seats a player where the last hand recorded them after they moved", async () => {
    const game = await recover("moved", [
      foldedHand(1, [
        { id: "p1", seat: 1 },
        { id: "p2", seat: 2 },
      ]),
      foldedHand(2, [
        { id: "p2", seat: 2 },
        { id: "p1", seat: 3 },
      ]),
    ]);

    assert.ok(game);
    assert.deepEqual(seatedPlayers(game).slice(0, 3), [undefined, "p2", "p1"]);
  });

  it("seats the player who took over a seat, not the one who left it", async () => {
    const game = await recover("replaced", [
      foldedHand(1, [
        { id: "p1", seat: 1 },
        { id: "p2", seat: 2 },
      ]),
      foldedHand(2, [
        { id: "p3", seat: 1 },
        { id: "p2", seat: 2 },
      ]),
    ]);

    assert.ok(game);
    assert.deepEqual(seatedPlayers(game).slice(0, 3), ["p3", "p2", undefined]);
  });

  it("leaves out a player who left the table before its last hand", async () => {
    const game = await recover("left", [
      foldedHand(1, [
        { id: "p1", seat: 1 },
        { id: "p2", seat: 2 },
        { id: "p3", seat: 3 },
      ]),
      foldedHand(2, [
        { id: "p2", seat: 2 },
        { id: "p1", seat: 1 },
      ]),
    ]);

    assert.ok(game);
    assert.deepEqual(seatedPlayers(game).slice(0, 3), ["p1", "p2", undefined]);
  });

  it("keeps a player missing from a last hand written before hands listed sitting-out players", async () => {
    const [first, last] = [
      foldedHand(1, [
        { id: "p1", seat: 1 },
        { id: "p2", seat: 2 },
        { id: "p3", seat: 3 },
      ]),
      foldedHand(2, [
        { id: "p2", seat: 2 },
        { id: "p1", seat: 1 },
      ]),
    ].map((hand) => ({
      ...hand,
      players: hand.players.map(({ id, seat, name, starting_stack }) => ({
        id,
        seat,
        name,
        starting_stack,
      })),
    }));
    const game = await recover("older", [first, last]);

    assert.ok(game);
    assert.deepEqual(seatedPlayers(game).slice(0, 3), ["p1", "p2", "p3"]);
    assert.equal(seatView(game, 2).sittingOut, true);
  });

  it("leaves out a player who left before a last hand that flags only who sat out", async () => {
    const left = foldedHand(1, [
      { id: "p1", seat: 1 },
      { id: "p2", seat: 2 },
      { id: "p3", seat: 3 },
    ]);
    const last = foldedHand(2, [
      { id: "p2", seat: 2 },
      { id: "p1", seat: 1 },
    ]);
    last.players = [
      { id: "p1", seat: 1, name: "p1", starting_stack: 99 },
      { id: "p2", seat: 2, name: "p2", starting_stack: 101 },
      {
        id: "p4",
        seat: 4,
        name: "p4",
        starting_stack: 0,
        is_sitting_out: true,
      },
    ];
    const game = await recover("flagged", [left, last]);

    assert.ok(game);
    assert.deepEqual(seatedPlayers(game).slice(0, 4), [
      "p1",
      "p2",
      undefined,
      "p4",
    ]);
  });

  it("takes a cash player's buy-in from the first hand they were dealt into", async () => {
    const waiting = foldedHand(1, [
      { id: "p2", seat: 2 },
      { id: "p3", seat: 3 },
    ]);
    waiting.players.push({
      id: "p1",
      seat: 1,
      name: "p1",
      starting_stack: 0,
      is_sitting_out: true,
    });
    const game = await recover("waited", [
      waiting,
      foldedHand(2, [
        { id: "p1", seat: 1, stack: 50 },
        { id: "p2", seat: 2, stack: 99 },
      ]),
    ]);

    assert.ok(game);
    assert.equal(rankingOf(game, 0).totalBuyIn, 5000);
  });

  for (const [type, speed, durationMinutes] of /** @type {const} */ ([
    ["Turbo", "turbo", 60],
    ["Semi-Turbo", "semi-turbo", 120],
    ["Normal", "normal", 180],
  ])) {
    it(`keeps the ${durationMinutes}-minute schedule of a ${type} Sit & Go recorded with older level times`, async () => {
      const expected = Game.createTournament({
        buyIn: 10,
        speed,
        durationMinutes,
      });
      const { small, big } = /** @type {{ small: number, big: number }} */ (
        expected.tournament.blindLevels[0]
      );
      const tournament_info = sitAndGoInfo(type, 1);
      const players = [
        { id: "p1", seat: 1, stack: 5000 },
        { id: "p2", seat: 2, stack: 5000 },
      ];

      const game = await recover(`legacy-${speed}`, [
        foldedHand(1, players, {
          sb: small / 100,
          bb: big / 100,
          tournament_info,
        }),
      ]);

      assert.ok(game?.tournament);
      assert.deepEqual(
        game.tournament.blindLevels,
        expected.tournament.blindLevels,
      );
    });
  }

  it("refuses a tournament hand that is not from a Sit & Go", async () => {
    await assert.rejects(
      recover("mtt", [
        foldedHand(
          1,
          [
            { id: "p1", seat: 1 },
            { id: "p2", seat: 2 },
          ],
          {
            tournament_info: { ...sitAndGoInfo("Semi-Turbo", 15), type: "MTT" },
          },
        ),
      ]),
      /expected Sit & Go tournament metadata/,
    );
  });

  it("refuses a Sit & Go whose blinds are not in its schedule", async () => {
    await assert.rejects(
      recover("odd-blinds", [
        foldedHand(
          1,
          [
            { id: "p1", seat: 1 },
            { id: "p2", seat: 2 },
          ],
          {
            sb: 7,
            bb: 13,
            tournament_info: sitAndGoInfo("Semi-Turbo", 15),
          },
        ),
      ]),
      /Sit & Go blind schedule does not contain 700\/1300/,
    );
  });

  it("names the last player with chips as winner of a Sit & Go without a summary", async () => {
    const game = await recover("finished", [
      foldedHand(
        1,
        [
          { id: "p1", seat: 1, stack: 50 },
          { id: "p2", seat: 2, stack: 9950 },
        ],
        { sb: 50, bb: 100, tournament_info: sitAndGoInfo("Semi-Turbo", 15) },
      ),
    ]);

    assert.ok(game);
    assert.equal(spectatorView(game).tournament?.winner, 1);
  });
});
