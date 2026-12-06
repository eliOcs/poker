import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { rm, writeFile } from "node:fs/promises";
import { recoverGameFromHistory } from "../../../src/backend/poker/recovery.js";
import { readTournamentSummary } from "../../../src/backend/poker/hand-history/io.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import * as Game from "../../../src/backend/poker/game.js";
import * as TournamentSummary from "../../../src/backend/poker/tournament-summary.js";
import { writeTournamentSummary } from "../../../src/backend/poker/hand-history/io.js";
import { createTempDataDir, restoreDataDir } from "../temp-data-dir.js";
import { finishedSummary } from "../finished-summary.js";
import { seatView } from "./test-helpers.js";

/** @type {string} */
let testDataDir;

const GAME_ID = "sngbusts";

const tournamentInfo = {
  tournament_number: GAME_ID,
  name: "Sit & Go",
  start_date_utc: "2026-02-07T08:00:00.000Z",
  currency: "USD",
  buyin_amount: 10,
  fee_amount: 0,
  initial_stack: 5000,
  type: "SnG",
  speed: { type: "Semi-Turbo", round_time: 15 },
};

/**
 * A Sit & Go hand at 50/100 whose pot goes to one player.
 * @param {number} number
 * @param {Record<string, number>} stacks - starting stack by player id
 * @param {[string, string, number?, boolean?][]} actions - player, action, amount, all in
 * @param {string} winner
 */
function sngHand(number, stacks, actions, winner) {
  // OHH records what a call or raise brings its player's stake to.
  /** @type {Map<string, number>} */
  const committed = new Map();
  for (const [player, , amount = 0] of actions) {
    committed.set(player, Math.max(committed.get(player) ?? 0, amount));
  }
  const pot = [...committed.values()].reduce((total, amount) => total + amount);
  return {
    game_number: `${GAME_ID}-${number}`,
    table_size: 6,
    dealer_seat: 1,
    small_blind_amount: 50,
    big_blind_amount: 100,
    ante_amount: 0,
    tournament: true,
    tournament_info: tournamentInfo,
    // Last seat first, so nothing can lean on the order players are listed in.
    players: Object.entries(stacks)
      .map(([id, stack], i) => ({
        id,
        seat: i + 1,
        name: id,
        starting_stack: stack,
        is_sitting_out: !actions.some(([player]) => player === id),
      }))
      .reverse(),
    rounds: [
      {
        id: 0,
        street: "Preflop",
        actions: actions.map(([player_id, action, amount, allIn], i) => ({
          action_number: i + 1,
          player_id,
          action,
          ...(amount === undefined ? {} : { amount }),
          ...(allIn ? { is_allin: true } : {}),
        })),
      },
    ],
    pots: [
      {
        number: 0,
        amount: pot,
        player_wins: [
          { player_id: winner, win_amount: pot, contributed_rake: 0 },
        ],
      },
    ],
  };
}

/** @param {object[]} hands */
async function recover(hands) {
  const content = hands
    .map((hand) => `${JSON.stringify({ ohh: hand })}\n\n`)
    .join("");
  await writeFile(`${testDataDir}/${GAME_ID}.ohh`, content, "utf8");
  const game = await recoverGameFromHistory(GAME_ID);
  assert.ok(game);
  return game;
}

/**
 * Plays the rebuilt Sit & Go to its end: the player at `loserSeat` busts,
 * and the one at `winnerSeat` wins it.
 * @param {import('../../../src/backend/poker/game.js').Game} game
 * @param {number} loserSeat
 * @param {number} winnerSeat
 */
async function finishPlaces(game, loserSeat, winnerSeat) {
  Game.startHand(game);
  Game.stopGameTick(game);
  const loser = game.seats[loserSeat];
  assert.ok(loser && !loser.empty);
  loser.stack = 0;
  Actions.endHand(game);
  await TournamentSummary.finalizeTournament(game, winnerSeat);
  const summary = await readTournamentSummary(GAME_ID);
  return summary?.tournament_finishes_and_winnings.map(
    (finish) => finish.player_name,
  );
}

describe("recovering Sit & Go busts", () => {
  beforeEach(async () => {
    testDataDir = await createTempDataDir();
    process.env.DATA_DIR = testDataDir;
  });

  afterEach(async () => {
    restoreDataDir();
    await rm(testDataDir, { recursive: true, force: true });
  });

  /** Carol busts in the first hand; the second lists her sitting out. */
  const carolBustsFirst = () => [
    sngHand(
      1,
      { p1: 5000, p2: 5000, p3: 100 },
      [
        ["p1", "Post SB", 50],
        ["p3", "Post BB", 100, true],
        ["p2", "Call", 100],
        ["p1", "Fold"],
      ],
      "p2",
    ),
    sngHand(
      2,
      { p1: 4950, p2: 5150, p3: 0 },
      [
        ["p1", "Post SB", 50],
        ["p2", "Post BB", 100],
        ["p1", "Fold"],
      ],
      "p2",
    ),
  ];

  it("places a Sit & Go player who busted before the game was rebuilt", async () => {
    const game = await recover(carolBustsFirst());

    assert.equal(seatView(game, 2).bustedPosition, 3);
    assert.deepEqual(await finishPlaces(game, 0, 1), ["p2", "p1", "p3"]);
  });

  it("places a busted player from hands written before they listed players sitting out", async () => {
    const hands = carolBustsFirst().map((hand) => ({
      ...hand,
      players: hand.players
        .filter((player) => !player.is_sitting_out)
        .map(({ id, seat, name, starting_stack }) => ({
          id,
          seat,
          name,
          starting_stack,
        })),
    }));
    const game = await recover(hands);

    assert.deepEqual(await finishPlaces(game, 0, 1), ["p2", "p1", "p3"]);
  });

  it("places Sit & Go players who busted in the same hand by the stacks they started it with", async () => {
    const game = await recover([
      sngHand(
        1,
        { p1: 5000, p2: 100, p3: 200, p4: 5000 },
        [
          ["p1", "Post SB", 50],
          ["p2", "Post BB", 100, true],
          ["p3", "Raise", 200, true],
          ["p4", "Fold"],
          ["p1", "Call", 200],
        ],
        "p1",
      ),
      sngHand(
        2,
        { p1: 5300, p2: 0, p3: 0, p4: 5000 },
        [
          ["p4", "Post SB", 50],
          ["p1", "Post BB", 100],
          ["p4", "Fold"],
        ],
        "p1",
      ),
    ]);

    assert.deepEqual(await finishPlaces(game, 3, 0), ["p1", "p4", "p3", "p2"]);
  });

  it("places Sit & Go players who busted in the same hand from equal stacks in seat order", async () => {
    const game = await recover([
      sngHand(
        1,
        { p1: 5000, p2: 200, p3: 200, p4: 5000 },
        [
          ["p1", "Post SB", 50],
          ["p2", "Post BB", 100],
          ["p3", "Raise", 200, true],
          ["p4", "Fold"],
          ["p1", "Call", 200],
          ["p2", "Call", 200, true],
        ],
        "p1",
      ),
    ]);

    assert.deepEqual(await finishPlaces(game, 3, 0), ["p1", "p4", "p2", "p3"]);
  });

  it("leaves a finished Sit & Go's places to its summary", async () => {
    await writeTournamentSummary(GAME_ID, {
      ...finishedSummary(GAME_ID),
      player_count: 3,
    });
    const game = await recover(carolBustsFirst());

    assert.equal(seatView(game, 2).bustedPosition, undefined);
  });
});
