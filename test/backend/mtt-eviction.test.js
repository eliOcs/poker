import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, utimesSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as Seat from "../../src/backend/poker/seat.js";
import { createMttContext, createUser } from "./mtt-test-context.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { writeTournamentTable } from "./write-tournament-table.js";

const ONE_HOUR_MS = 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * ONE_HOUR_MS;
const START = Date.parse("2026-03-14T12:00:00.000Z");

describe("mtt eviction", () => {
  const ctx = createMttContext();
  /** @type {string} */
  let dataDir;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = dataDir;
    ctx.setup();
  });

  afterEach(async () => {
    ctx.teardown();
    restoreDataDir();
    await rm(dataDir, { recursive: true, force: true });
  });

  /** @param {string} owner */
  function createTournament(owner) {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser(owner),
      buyIn: 500,
      tableSize: 6,
      maxRebuys: 0,
      entryPeriodLevels: 0,
    });
    ctx.manager.registerPlayer(tournamentId, createUser(`${owner}-rival`));
    return tournamentId;
  }

  /** A two-player tournament ends when its rival busts. */
  async function finishTournament() {
    const tournamentId = createTournament("owner");
    ctx.manager.startTournament(tournamentId, "owner");
    const table =
      /** @type {import("../../src/backend/poker/game.js").MttGame} */ (
        [...ctx.games.values()][0]
      );
    const rival = table.seats.find(
      (seat) => !seat.empty && seat.player.id === "owner-rival",
    );
    assert.ok(rival && !rival.empty);
    writeTournamentTable(tournamentId, table.id, ["owner", "owner-rival"]);
    rival.stack = 0;
    Seat.sitOut(rival);
    ctx.manager.handleHandFinalized(table);
    while (!existsSync(join(dataDir, `${tournamentId}.ots`))) await delay(1);
    return { tournamentId, tableId: table.id };
  }

  /**
   * @param {number} now
   * @param {Map<unknown, { tournamentId?: string, gameId?: string }>} [clientConnections]
   */
  function sweep(now, clientConnections = new Map()) {
    return ctx.manager.evictInactiveTournaments(
      /** @type {import("../../src/backend/mtt-eviction.js").ClientConnections} */ (
        clientConnections
      ),
      now,
    );
  }

  it("drops a finished tournament and stops its tables an hour after anyone last watched it, then rebuilds it from its summary", async () => {
    const { tournamentId, tableId } = await finishTournament();
    const table =
      /** @type {import("../../src/backend/poker/game.js").Game} */ (
        ctx.games.get(tableId)
      );
    table.tickTimer = setInterval(() => {}, 1000).unref();

    const elsewhere = new Map([
      [{}, { tournamentId: "other" }],
      [{}, { gameId: "cash" }],
    ]);

    assert.deepEqual(sweep(START), []);
    assert.deepEqual(sweep(START + ONE_HOUR_MS - 1, elsewhere), []);
    assert.deepEqual(sweep(START + ONE_HOUR_MS, elsewhere), [tournamentId]);

    assert.equal(ctx.manager.getTournament(tournamentId), undefined);
    assert.equal(ctx.games.has(tableId), false);
    assert.equal(table.tickTimer, undefined);
    assert.equal(
      ctx.manager.findTournamentView(tournamentId, "owner")?.status,
      "finished",
    );
  });

  it("drops a tournament rebuilt from its summary again once nobody watches it", async () => {
    const { tournamentId } = await finishTournament();
    sweep(START);
    sweep(START + ONE_HOUR_MS);
    ctx.manager.findTournamentView(tournamentId, "owner");

    sweep(START + 2 * ONE_HOUR_MS);

    assert.deepEqual(sweep(START + 3 * ONE_HOUR_MS), [tournamentId]);
  });

  it("keeps a finished tournament while its lobby or a table is open, and counts the hour from when it closes", async () => {
    const { tournamentId } = await finishTournament();
    const watching = new Map([[{}, { tournamentId }]]);

    sweep(START);
    assert.deepEqual(sweep(START + 2 * ONE_HOUR_MS, watching), []);
    assert.deepEqual(sweep(START + 3 * ONE_HOUR_MS - 1), []);

    assert.deepEqual(sweep(START + 3 * ONE_HOUR_MS), [tournamentId]);
  });

  it("keeps a running tournament", () => {
    const tournamentId = createTournament("owner");
    ctx.manager.startTournament(tournamentId, "owner");

    sweep(START);

    assert.deepEqual(sweep(START + 2 * ONE_HOUR_MS), []);
    assert.equal(
      ctx.manager.findTournamentView(tournamentId, "owner")?.status,
      "running",
    );
  });

  it("drops a tournament in registration an hour after anyone last watched it, then brings it back from its save", () => {
    const tournamentId = createTournament("owner");
    const lobby = ctx.manager.findTournamentView(tournamentId, "owner");

    sweep(START);

    assert.deepEqual(sweep(START + ONE_HOUR_MS), [tournamentId]);
    assert.deepEqual(
      ctx.manager.findTournamentView(tournamentId, "owner"),
      lobby,
    );
  });

  it("deletes the save of a tournament in registration nobody changed or watched for 30 days", () => {
    const tournamentId = createTournament("owner");
    sweep(START);
    sweep(START + ONE_HOUR_MS);
    const savePath = join(dataDir, `${tournamentId}.mtt.json`);

    sweep(Date.now() + THIRTY_DAYS_MS - ONE_HOUR_MS);
    assert.equal(existsSync(savePath), true);

    sweep(Date.now() + THIRTY_DAYS_MS + ONE_HOUR_MS);
    assert.equal(existsSync(savePath), false);
    assert.equal(
      ctx.manager.findTournamentView(tournamentId, "owner"),
      undefined,
    );
  });

  it("counts the 30 days of a tournament in registration from when it was last watched", () => {
    const tournamentId = createTournament("owner");
    const savePath = join(dataDir, `${tournamentId}.mtt.json`);
    const now = Date.now();
    const lastChange = new Date(now - 2 * THIRTY_DAYS_MS);
    utimesSync(savePath, lastChange, lastChange);

    sweep(now);
    assert.equal(existsSync(savePath), true);
    assert.deepEqual(sweep(now + ONE_HOUR_MS), [tournamentId]);

    assert.equal(existsSync(savePath), true);
  });
});
