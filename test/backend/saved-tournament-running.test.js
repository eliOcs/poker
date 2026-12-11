import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import * as PokerGame from "../../src/backend/poker/game-engine.js";
import { HAND_COUNTDOWN_TICKS } from "../../src/backend/poker/game-constants.js";
import { ticksToSeconds } from "../../src/shared/duration.js";
import * as ActionClock from "../../src/backend/poker/action-clock.js";
import * as Seat from "../../src/backend/poker/seat.js";
import * as Tournament from "../../src/shared/tournament.js";
import * as Store from "../../src/backend/store.js";
import { getAvatarRevision } from "../../src/backend/avatar.js";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import { createMttContext, createUser } from "./mtt-test-context.js";
import { createTempDataDir, restoreDataDir } from "./temp-data-dir.js";
import { setupPreflop, spectatorView } from "./poker/test-helpers.js";

/**
 * @typedef {import("../../src/backend/poker/game.js").MttGame} MttGame
 */

describe("saved running tournament", () => {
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

  /**
   * @param {number} [players]
   * @param {number} [tableSize]
   * @param {number} [maxRebuys]
   */
  function startTournament(players = 3, tableSize = 6, maxRebuys = 0) {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize,
      maxRebuys,
    });
    for (let index = 2; index <= players; index += 1) {
      ctx.manager.registerPlayer(tournamentId, createUser(`p${index}`));
    }
    ctx.manager.startTournament(tournamentId, "owner");
    return tournamentId;
  }

  /** @param {string} tournamentId */
  function lobby(tournamentId) {
    return ctx.manager.findTournamentView(tournamentId, "owner");
  }

  /** @param {string} tournamentId */
  function openTable(tournamentId) {
    const table = lobby(tournamentId)?.tables.find(({ closed }) => !closed);
    return /** @type {MttGame} */ (ctx.games.get(String(table?.tableId)));
  }

  /**
   * @param {MttGame} game
   * @param {string} playerId
   */
  function seatOf(game, playerId) {
    const seat = game.seats.find((s) => !s.empty && s.player.id === playerId);
    assert.ok(seat && !seat.empty);
    return seat;
  }

  /**
   * Ends a hand at the table in which the given players lose every chip.
   * @param {MttGame} game
   * @param {string[]} playerIds
   */
  function bust(game, ...playerIds) {
    for (const playerId of playerIds) {
      const seat = seatOf(game, playerId);
      seat.stack = 0;
      Seat.sitOut(seat);
    }
    ctx.manager.handleHandFinalized(game);
  }

  /**
   * @param {string} tournamentId
   * @param {number} count
   */
  function ticks(tournamentId, count) {
    for (let tick = 0; tick < count; tick += 1) {
      ctx.manager.tickTournament(tournamentId);
    }
  }

  /**
   * @param {string} tournamentId
   * @param {string} playerId
   */
  function stackOf(tournamentId, playerId) {
    const seat = spectatorView(openTable(tournamentId)).seats.find(
      (candidate) => !candidate.empty && candidate.player.id === playerId,
    );
    return seat && !seat.empty ? seat.stack : undefined;
  }

  /**
   * What a table holds, leaving out who is connected and the countdown to its
   * next hand, which a restart starts over.
   * @param {MttGame} game
   */
  function tableState(game) {
    const { handNumber, hand, seats } = spectatorView(game);
    return {
      handNumber,
      phase: hand.phase,
      seats: seats.map((seat) =>
        seat.empty ? null : { id: seat.player.id, stack: seat.stack },
      ),
    };
  }

  it("brings back a running tournament with its tables as they stood, and runs its clock on", () => {
    const tournamentId = startTournament();
    const before = lobby(tournamentId);
    const tableBefore = tableState(openTable(tournamentId));

    ctx.restart();

    assert.deepEqual(lobby(tournamentId), before);
    assert.deepEqual(tableState(openTable(tournamentId)), tableBefore);
    ctx.runningClocks.at(-1)?.();
    assert.equal(
      lobby(tournamentId)?.timeToNextLevel,
      Number(before?.timeToNextLevel) - 1,
    );
  });

  it("brings back its players and tables as a hand in progress at shutdown found them", () => {
    const tournamentId = startTournament(3, 2);
    bust(openTable(tournamentId), "p2");
    const before = lobby(tournamentId);
    const finalTable = openTable(tournamentId);
    const tableBefore = tableState(finalTable);
    setupPreflop(finalTable);

    ctx.manager.close();
    ctx.restart();

    assert.deepEqual(lobby(tournamentId), before);
    assert.deepEqual(tableState(openTable(tournamentId)), tableBefore);
  });

  it("counts down to the next hand at a table shut down in a hand it dealt on its own", () => {
    const tournamentId = startTournament();
    const table = openTable(tournamentId);
    table.pendingHandHistory = [{ potAmount: 0, awards: [] }];
    PokerGame.startHandAfterCountdown(table, (message) => {
      if (message.type === "handEnded") ctx.manager.handleHandFinalized(table);
      return { recipients: 0, maxPayloadBytes: 0 };
    });

    ctx.manager.close();
    ctx.restart();

    assert.equal(
      spectatorView(openTable(tournamentId)).countdown,
      ticksToSeconds(HAND_COUNTDOWN_TICKS),
    );
  });

  it("seats its players under the names and avatars they have now", () => {
    const tournamentId = startTournament();
    Store.saveUser({
      ...createUser("p2", "Robert"),
      settings: { volume: 0.75, vibration: true, avatar: DEFAULT_AVATAR },
    });

    ctx.restart();

    const p2 = spectatorView(openTable(tournamentId)).seats.find(
      (seat) => !seat.empty && seat.player.id === "p2",
    );
    assert.deepEqual(p2 && !p2.empty && p2.player, {
      id: "p2",
      name: "Robert",
      avatarRevision: getAvatarRevision(DEFAULT_AVATAR),
    });
  });

  it("brings back what a server that crashed last saved: each finished hand", () => {
    const tournamentId = startTournament(3, 2);
    bust(openTable(tournamentId), "p2");
    const before = lobby(tournamentId);

    ctx.restart();

    assert.deepEqual(lobby(tournamentId), before);
  });

  it("brings back a clock that ran since the last change only when the server shut down", () => {
    const tournamentId = startTournament();
    const started = lobby(tournamentId);
    ticks(tournamentId, 2);
    const shutDown = lobby(tournamentId);

    ctx.restart();
    assert.equal(
      lobby(tournamentId)?.timeToNextLevel,
      started?.timeToNextLevel,
    );
    ticks(tournamentId, 2);
    ctx.manager.close();
    ctx.restart();

    assert.equal(
      lobby(tournamentId)?.timeToNextLevel,
      shutDown?.timeToNextLevel,
    );
  });

  it("brings back a new name", () => {
    const tournamentId = startTournament();
    ctx.manager.renameTournament(tournamentId, "Friday Night", "owner");

    ctx.restart();

    assert.equal(lobby(tournamentId)?.name, "Friday Night");
  });

  it("brings back a player who registered late", () => {
    const tournamentId = startTournament();
    ctx.manager.registerPlayer(tournamentId, createUser("late"));
    const before = lobby(tournamentId);

    ctx.restart();

    assert.deepEqual(lobby(tournamentId), before);
  });

  it("brings back a busted player still choosing whether to re-enter, who can then re-enter", () => {
    const tournamentId = startTournament(3, 6, 1);
    bust(openTable(tournamentId), "p2");

    ctx.restart();

    const table = openTable(tournamentId);
    assert.equal(
      ctx.manager.handleTableAction(seatOf(table, "p2").player, table, "rebuy"),
      true,
    );
    assert.equal(stackOf(tournamentId, "p2"), Tournament.INITIAL_STACK);
  });

  it("brings back a busted player who re-entered", () => {
    const tournamentId = startTournament(3, 6, 1);
    const table = openTable(tournamentId);
    bust(table, "p2");
    ctx.manager.handleTableAction(seatOf(table, "p2").player, table, "rebuy");

    ctx.restart();

    assert.equal(stackOf(tournamentId, "p2"), Tournament.INITIAL_STACK);
  });

  it("brings back a clock called on players choosing whether to re-enter", () => {
    const tournamentId = startTournament(4, 6, 1);
    const table = openTable(tournamentId);
    bust(table, "p2", "p3");
    const p2 = seatOf(table, "p2").player;
    ctx.manager.handleTableAction(p2, table, "rebuy");
    ticks(tournamentId, ActionClock.CLOCK_WAIT_TICKS);
    ctx.manager.handleTableAction(p2, table, "callClock");
    const clock = spectatorView(table).hand.clockRemaining;
    assert.ok(clock);

    ctx.restart();

    assert.equal(
      spectatorView(openTable(tournamentId)).hand.clockRemaining,
      clock,
    );
  });

  it("drops its save once it finishes", () => {
    const tournamentId = startTournament(2);

    bust(openTable(tournamentId), "p2");

    assert.equal(lobby(tournamentId)?.status, "finished");
    assert.equal(existsSync(join(dataDir, `${tournamentId}.mtt.json`)), false);
  });

  it("drops its save once its clock finishes it", () => {
    const tournamentId = startTournament(2, 6, 1);
    const table = openTable(tournamentId);
    bust(table, "p2");
    ticks(tournamentId, ActionClock.CLOCK_WAIT_TICKS);
    const owner = seatOf(table, "owner").player;
    ctx.manager.handleTableAction(owner, table, "callClock");

    ticks(tournamentId, ActionClock.CLOCK_DURATION_TICKS);

    assert.equal(lobby(tournamentId)?.status, "finished");
    assert.equal(existsSync(join(dataDir, `${tournamentId}.mtt.json`)), false);
  });

  /**
   * @param {string} tournamentId
   * @param {(saved: any) => void} change
   */
  function changeSave(tournamentId, change) {
    const path = join(dataDir, `${tournamentId}.mtt.json`);
    const saved = JSON.parse(readFileSync(path, "utf8"));
    change(saved);
    writeFileSync(path, JSON.stringify(saved));
  }

  for (const [problem, change] of [
    [
      "seats a player elsewhere than its table does",
      (saved) => (saved.tournament.entrants[0].state.seatIndex += 1),
    ],
    ["misses a table", (saved) => (saved.games = [])],
    [
      "holds another tournament's table",
      (saved) => (saved.games[0].tournamentId = "other"),
    ],
    [
      "is past the end of its blind schedule",
      (saved) => (saved.tournament.level = 99),
    ],
  ]) {
    it(`refuses a save that ${problem}, and logs it`, (t) => {
      const errors = t.mock.method(console, "error", () => {});
      const tournamentId = startTournament();

      ctx.restart(() => changeSave(tournamentId, change));

      assert.equal(lobby(tournamentId), undefined);
      assert.match(
        String(errors.mock.calls[0]?.arguments[0]),
        /saved tournament refused/,
      );
    });
  }
});
