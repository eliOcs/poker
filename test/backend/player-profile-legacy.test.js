import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import * as Store from "../../src/backend/store.js";
import { getPlayerProfile } from "../../src/backend/player-profile.js";
import {
  writeHandToFile,
  writeTournamentSummary,
} from "../../src/backend/poker/hand-history/io.js";
import * as Game from "../../src/backend/poker/game.js";
import * as Seat from "../../src/backend/poker/seat.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { createHand } from "./player-profile-test-helpers.js";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import { DEFAULT_SETTINGS } from "../../src/backend/user.js";
import { finishedSummary } from "./finished-summary.js";

const EPOCH = new Date(0).toISOString();

const sitAndGoInfo = {
  tournament_number: "sng1",
  name: "Sit & Go",
  start_date_utc: "2026-03-01T12:00:00.000Z",
  currency: "USD",
  buyin_amount: 5,
  fee_amount: 0,
  initial_stack: 10,
  type: "SnG",
  speed: { type: "Semi-Turbo", round_time: 15 },
};

/**
 * Writes a hand in which player1 folds the small blind to player2.
 * @param {string} tableId
 * @param {number} handNumber
 * @param {object} [changes] - fields to replace in the hand
 * @param {number} [scale] - multiplies every amount, for tournament blinds
 */
async function writeFoldedHand(tableId, handNumber, changes = {}, scale = 1) {
  const hand = createHand(
    tableId,
    handNumber,
    0.75 * scale,
    [
      {
        action_number: 1,
        player_id: "player1",
        action: "Post SB",
        amount: 0.25 * scale,
      },
      {
        action_number: 2,
        player_id: "player2",
        action: "Post BB",
        amount: 0.5 * scale,
      },
      { action_number: 3, player_id: "player1", action: "Fold" },
    ],
    [{ player_id: "player2", win_amount: 0.75 * scale, contributed_rake: 0 }],
  );
  Object.assign(hand, {
    small_blind_amount: 0.25 * scale,
    big_blind_amount: 0.5 * scale,
    players: hand.players.map((player) => ({
      ...player,
      starting_stack: 10 * scale,
    })),
    ...changes,
  });
  writeHandToFile(tableId, hand);
}

const SIT_AND_GO_SCALE = 100;

/**
 * @param {string} tableId
 * @param {{ tournamentId?: string, lastHandNumber?: number, lastPlayedAt?: string }} [link]
 */
function linkTable(tableId, link = {}) {
  Store.recordPlayerTableActivity([
    {
      playerId: "player1",
      tableId,
      lastHandNumber: 1,
      lastPlayedAt: "2026-03-01T12:00:00.000Z",
      ...link,
    },
  ]);
}

/**
 * @param {string} tournamentId
 * @param {string} lastTableId
 */
function linkTournament(tournamentId, lastTableId) {
  Store.recordPlayerTournamentActivity([
    {
      playerId: "player1",
      tournamentId,
      lastTableId,
      lastHandNumber: 1,
      lastPlayedAt: "2026-03-01T12:00:00.000Z",
    },
  ]);
}

const mttInfo = (/** @type {string} */ tournamentId) => ({
  tournament: true,
  tournament_info: {
    ...sitAndGoInfo,
    tournament_number: tournamentId,
    name: "Multi-Table Tournament",
    type: "MTT",
  },
});

/** @param {Map<string, import("../../src/backend/poker/game.js").Game>} [games] */
const profileOf = (games = new Map()) =>
  getPlayerProfile(games, "player1", () => undefined);

describe("player profile from incomplete records", () => {
  /** @type {string} */
  let dataDir;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    Store._reset();
    Store.initialize(":memory:");
  });

  afterEach(async () => {
    Store.close();
    restoreDataDir();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("names a player without an account after their latest hand and dates them from their first", async () => {
    await writeFoldedHand("t1", 1);
    await writeFoldedHand("t1", 2, {
      players: [
        { id: "player1", seat: 0, name: "Alicia", starting_stack: 10 },
        { id: "player2", seat: 1, name: "Bob", starting_stack: 10 },
      ],
    });
    linkTable("t1", { lastHandNumber: 2 });
    const elsewhere = Game.create({ seats: 6 });
    elsewhere.seats[0] = Seat.occupied({ id: "player2" }, 1000);

    const profile = await profileOf(new Map([[elsewhere.id, elsewhere]]));

    assert.equal(profile?.name, "Alicia");
    assert.equal(profile?.joinedAt, "2026-03-01T12:00:00.000Z");
    assert.equal(profile?.online, false);
    assert.equal(profile && "avatarRevision" in profile, false);
  });

  it("names the avatar a player chose", async () => {
    Store.saveUser({
      id: "player1",
      name: "Alice",
      settings: { ...DEFAULT_SETTINGS, avatar: DEFAULT_AVATAR },
    });

    const profile = await profileOf();

    assert.equal(typeof profile?.avatarRevision, "string");
  });

  it("dates and numbers a game from its hands when its index row lacks them", async () => {
    await writeFoldedHand("t1", 1);
    linkTable("t1", { lastHandNumber: 0, lastPlayedAt: EPOCH });

    const profile = await profileOf();

    assert.equal(
      profile?.recentGames[0]?.lastPlayedAt,
      "2026-03-01T12:00:00.000Z",
    );
    assert.equal(profile?.recentGames[0]?.lastHandNumber, 1);
  });

  it("orders games last played at the same moment by id", async () => {
    await writeFoldedHand("t1", 1);
    await writeFoldedHand("t2", 1);
    linkTable("t1");
    linkTable("t2");

    const profile = await profileOf();

    assert.deepEqual(
      profile?.recentGames.map((game) => game.tableId),
      ["t2", "t1"],
    );
  });

  it("skips tables and tournaments whose hand history is gone", async () => {
    Store.saveUser({
      id: "player1",
      name: "Alice",
      settings: DEFAULT_SETTINGS,
    });
    linkTable("gone");
    linkTournament("mtt1", "gonetoo");

    const profile = await profileOf();

    assert.deepEqual(profile?.recentGames, []);
  });

  it("counts nothing for a running tournament that a restart ended", async () => {
    await writeFoldedHand("t1", 1, mttInfo("mtt1"));
    linkTable("t1", { tournamentId: "mtt1" });
    linkTournament("mtt1", "t1");

    const profile = await profileOf();

    assert.equal(profile?.recentGames[0]?.netWinnings, 0);
    assert.equal(profile?.recentGames[0]?.tournamentId, "mtt1");
  });

  it("reads a tournament table indexed without its tournament", async () => {
    await writeFoldedHand("t1", 1, mttInfo("mtt1"));
    linkTable("t1", { tournamentId: "mtt1" });

    const profile = await profileOf();

    assert.deepEqual(profile?.recentGames[0], {
      gameId: "t1",
      tableId: "t1",
      tournamentId: "mtt1",
      gameType: "mtt",
      netWinnings: 0,
      handsPlayed: 1,
      lastPlayedAt: "2026-03-01T12:00:00.000Z",
      lastHandNumber: 1,
    });
  });

  it("reads a tournament indexed without its tables", async () => {
    await writeFoldedHand("t1", 1, mttInfo("mtt1"));
    linkTournament("mtt1", "t1");

    const profile = await profileOf();

    assert.equal(profile?.recentGames[0]?.tournamentId, "mtt1");
    assert.equal(profile?.totalHands, 1);
  });

  it("counts nothing for a Sit & Go player missing from a summary that names players", async () => {
    await writeFoldedHand(
      "sng1",
      1,
      { tournament: true, tournament_info: sitAndGoInfo },
      SIT_AND_GO_SCALE,
    );
    linkTable("sng1");
    const summary = finishedSummary("sng1");
    await writeTournamentSummary("sng1", {
      ...summary,
      tournament_finishes_and_winnings:
        summary.tournament_finishes_and_winnings.map((finish, index) => ({
          ...finish,
          player_name: ["Bob", "Alice"][index],
        })),
    });

    const profile = await profileOf();

    assert.equal(profile?.recentGames[0]?.netWinnings, 0);
  });

  it("counts nothing for a running Sit & Go whose table has no save", async () => {
    await writeFoldedHand(
      "sng1",
      1,
      { tournament: true, tournament_info: sitAndGoInfo },
      SIT_AND_GO_SCALE,
    );
    linkTable("sng1");

    const profile = await profileOf();

    assert.equal(profile?.recentGames[0]?.gameType, "sitngo");
    assert.equal(profile?.recentGames[0]?.netWinnings, 0);
  });
});
