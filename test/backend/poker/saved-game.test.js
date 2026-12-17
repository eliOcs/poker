import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createBotTable } from "../../../src/backend/bot-table.js";
import * as PokerGame from "../../../src/backend/poker/game.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import {
  SAVED_GAME_VERSION,
  loadSavedGame,
  resaveGame,
  saveGame,
  saveLeavingMemory,
} from "../../../src/backend/poker/saved-game.js";
import { createHeadsUpGame, runClock, spectatorView } from "./test-helpers.js";
import {
  FIRST_SEAT,
  seatIndex,
} from "../../../src/backend/poker/seat-index.js";
import * as TableLog from "../../../src/backend/poker/table-log.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import { shouldTickBeRunning } from "../../../src/backend/poker/game-tick.js";
import { createTempDataDir, restoreDataDir } from "../temp-data-dir.js";

/** A Sit & Go two players sit at, one of them busted out. */
function sitAndGo() {
  const game = PokerGame.createTournament({ seats: 6 });
  game.seats[0] = Seat.occupied({ id: "alice", name: "Alice" }, 9000);
  game.seats[2] = {
    ...Seat.occupied({ id: "bob", name: "Bob" }, 0, true),
    bustedPosition: 2,
  };
  game.handNumber = 7;
  TableLog.append(game.tableLog, {
    kind: "chat",
    seat: FIRST_SEAT,
    name: "Alice",
    message: "gg",
  });
  TableLog.append(game.tableLog, {
    kind: "emote",
    seat: seatIndex(2),
    name: undefined,
    emoji: "😂",
  });
  TableLog.append(game.tableLog, {
    kind: "voice",
    seat: FIRST_SEAT,
    name: "Alice",
  });
  TableLog.append(game.tableLog, { kind: "hand", handNumber: 7 });
  TableLog.append(game.tableLog, {
    kind: "show",
    seat: FIRST_SEAT,
    name: "Alice",
    cards: ["As", "Kh"],
  });
  TableLog.append(game.tableLog, {
    kind: "board",
    street: "flop",
    cards: ["Ac", "Kd", "9h"],
  });
  TableLog.append(game.tableLog, {
    kind: "win",
    seat: FIRST_SEAT,
    name: "Alice",
    amount: 800,
    hand: "Pair of Aces",
    pot: { index: 1, count: 2 },
  });
  TableLog.append(game.tableLog, {
    kind: "action",
    seat: FIRST_SEAT,
    name: "Alice",
    action: "raise",
    amount: 400,
    allIn: false,
  });
  TableLog.append(game.tableLog, {
    kind: "action",
    seat: seatIndex(2),
    name: undefined,
    action: "fold",
  });
  return game;
}

describe("saved games", () => {
  /** @type {string} */
  let dataDir;

  beforeEach(async () => {
    dataDir = await createTempDataDir();
    process.env.DATA_DIR = join(dataDir, "not", "yet", "made");
  });

  afterEach(async () => {
    restoreDataDir();
    await rm(dataDir, { recursive: true, force: true });
  });

  /** @param {string} gameId */
  const savedFile = (gameId) =>
    join(dataDir, "not", "yet", "made", `${gameId}.game.json`);

  it("brings a game back as it was saved, without its process's timers and hand log, or a hand counting down", () => {
    const game = sitAndGo();
    const expected = {
      ...game,
      deck: [],
      seats: game.seats.map((seat) =>
        seat.empty ? seat : { ...seat, disconnected: true },
      ),
    };
    game.tickTimer = setInterval(() => {}, 1000);
    game.handLog = { level: "info", message: "", timestamp: 0, context: {} };
    game.countdown = 3;

    saveGame(game);
    clearInterval(game.tickTimer);

    // JSON leaves out fields that hold undefined, as absent ones read the same.
    assert.deepEqual(
      loadSavedGame(game.id),
      JSON.parse(JSON.stringify(expected)),
    );
    assert.equal(existsSync(`${savedFile(game.id)}.tmp`), false);
  });

  it("brings back a finished Sit & Go with its winner", () => {
    const game = sitAndGo();
    game.tournament.winner = FIRST_SEAT;

    saveGame(game);

    assert.equal(loadSavedGame(game.id)?.tournament?.winner, 0);
  });

  it("keeps the bots at a bot table connected and deals on", (t) => {
    const game = createBotTable({ id: "alice", name: "Alice" });
    saveGame(game);

    const restored = loadSavedGame(game.id);
    assert.ok(restored);
    assert.deepEqual(
      restored.seats.map((seat) => !seat.empty && seat.disconnected),
      [true, false, false, false, false, false],
    );
    runClock(t, restored, 10);
    assert.equal(spectatorView(restored).handNumber, 1);
  });

  it("saves no table of a running MTT, which is not restored", () => {
    const game = PokerGame.createMttTable({
      tournamentId: "mtt1",
      tableName: "Table 1",
      startTime: "2026-01-01T00:00:00.000Z",
    });

    saveGame(game);

    assert.equal(loadSavedGame(game.id), undefined);
  });

  it("refuses a saved game written for another version or table", async () => {
    const game = sitAndGo();
    saveGame(game);
    const saved = JSON.parse(await readFile(savedFile(game.id), "utf8"));
    await writeFile(savedFile("other"), JSON.stringify(saved));
    saved.version = SAVED_GAME_VERSION + 1;
    await writeFile(savedFile(game.id), JSON.stringify(saved));

    for (const gameId of [game.id, "other"]) {
      assert.throws(() => loadSavedGame(gameId), /does not fit this version/);
    }
  });

  /**
   * @typedef {{ level: number, small: number, big: number, ante: number }} SavedBlinds
   * @typedef {object} SavedSitAndGo
   * @property {number} button
   * @property {{ stack: number }[]} seats
   * @property {{ phase: string }} hand
   * @property {{ startTime: string, level: number, blindLevels: SavedBlinds[] }} tournament
   */
  /** @type {[string, (game: SavedSitAndGo) => object, string][]} */
  const MALFORMED = [
    [
      "a negative stack",
      (g) => ({
        ...g,
        seats: g.seats.map((seat, i) =>
          i === 0 ? { ...seat, stack: -1 } : seat,
        ),
      }),
      "seats[0].stack",
    ],
    ["a button past the seats", (g) => ({ ...g, button: 6 }), "button"],
    [
      "a hand being played",
      (g) => ({ ...g, hand: { ...g.hand, phase: "flop" } }),
      "hand.phase",
    ],
    [
      "a Sit & Go without its tournament",
      (g) => ({ ...g, tournament: undefined }),
      "tournament",
    ],
    [
      "a start time that is not a time",
      (g) => ({ ...g, tournament: { ...g.tournament, startTime: "noon" } }),
      "tournament.startTime",
    ],
    [
      "a level its schedule lacks",
      (g) => ({ ...g, tournament: { ...g.tournament, level: 99 } }),
      "tournament.level",
    ],
    [
      "a gap in its blind schedule",
      (g) => ({
        ...g,
        tournament: {
          ...g.tournament,
          blindLevels: g.tournament.blindLevels.filter((b) => b.level !== 2),
        },
      }),
      "tournament.level",
    ],
  ];

  it("restores a table saved before it kept a log with an empty log", async () => {
    const game = sitAndGo();
    saveGame(game);
    const saved = JSON.parse(await readFile(savedFile(game.id), "utf8"));
    delete saved.game.tableLog;
    await writeFile(savedFile(game.id), JSON.stringify(saved));

    assert.deepEqual(loadSavedGame(game.id)?.tableLog, []);
  });

  it("restores a table saved before seats kept their betting, presence and who sees their cards", async () => {
    const game = sitAndGo();
    game.seats[2] = {
      ...Seat.occupied({ id: "bob", name: "Bob" }, 0),
      presence: { kind: "sitting-out", missedBigBlind: true },
    };
    saveGame(game);
    const saved = JSON.parse(await readFile(savedFile(game.id), "utf8"));
    for (const seat of [saved.game.seats[0], saved.game.seats[2]]) {
      const { presence } = seat;
      delete seat.disclosure;
      delete seat.betting;
      delete seat.presence;
      Object.assign(seat, {
        folded: false,
        allIn: false,
        sittingOut: presence.kind === "sitting-out",
        pendingSitOut: false,
        missedBigBlind: presence.missedBigBlind ?? false,
        cardsRevealed: false,
        shownCards: [false, false],
      });
    }
    await writeFile(savedFile(game.id), JSON.stringify(saved));

    const restored = loadSavedGame(game.id);

    assert.deepEqual(
      [restored?.seats[0], restored?.seats[2]],
      [
        { ...game.seats[0], disconnected: true },
        { ...game.seats[2], disconnected: true },
      ],
    );
  });

  for (const breakPhase of [
    { kind: "none" },
    { kind: "pending" },
    { kind: "on", elapsedTicks: 3 },
  ]) {
    it(`restores a Sit & Go saved with its ${breakPhase.kind} break as flags`, async () => {
      const game = sitAndGo();
      game.tournament.breakPhase = breakPhase;
      saveGame(game);
      const saved = JSON.parse(await readFile(savedFile(game.id), "utf8"));
      delete saved.game.tournament.breakPhase;
      Object.assign(saved.game.tournament, {
        onBreak: breakPhase.kind === "on",
        pendingBreak: breakPhase.kind === "pending",
        breakTicks: breakPhase.elapsedTicks ?? 0,
      });
      await writeFile(savedFile(game.id), JSON.stringify(saved));

      const restored = loadSavedGame(game.id);

      assert.deepEqual(restored?.tournament?.breakPhase, breakPhase);
    });
  }

  it("restores a table between hands without a turn or runout left in its save", async () => {
    const game = sitAndGo();
    saveGame(game);
    const saved = JSON.parse(await readFile(savedFile(game.id), "utf8"));
    saved.game.hand.turn = { seat: 0, open: true };
    saved.game.runout = { delayTicks: 1 };
    saved.game.collectingBets = "sweeping";
    await writeFile(savedFile(game.id), JSON.stringify(saved));

    const restored = loadSavedGame(game.id);

    assert.ok(restored);
    assert.equal(shouldTickBeRunning(restored), false);
  });

  for (const [what, change, path] of MALFORMED) {
    it(`refuses a saved game with ${what}`, async () => {
      const game = sitAndGo();
      saveGame(game);
      const saved = JSON.parse(await readFile(savedFile(game.id), "utf8"));
      saved.game = change(saved.game);
      await writeFile(savedFile(game.id), JSON.stringify(saved));

      assert.throws(
        () => loadSavedGame(game.id),
        new RegExp(`→ at ${RegExp.escape(path)}$`, "m"),
      );
    });
  }

  it("keeps the finished hand, which its history holds, out of the save", () => {
    const game = sitAndGo();
    game.board.cards = ["As", "Kd", "7c"];
    game.winnerMessage = { playerName: "Alice", amount: 300, isSplit: false };
    const alice =
      /** @type {import('../../../src/backend/poker/seat.js').OccupiedSeat} */ (
        game.seats[0]
      );
    alice.cards = ["Ah", "Ad"];
    alice.totalInvested = 300;
    alice.handResult = 300;

    saveGame(game);

    const restored = loadSavedGame(game.id);
    assert.deepEqual(restored?.board.cards, []);
    assert.deepEqual(restored?.deck, []);
    assert.equal(restored?.winnerMessage, undefined);
    assert.deepEqual(restored?.seats[0], {
      ...Seat.occupied({ id: "alice", name: "Alice" }, 9000),
      disconnected: true,
    });
  });

  describe("bringing a save in line with its table", () => {
    it("saves a table between hands as it is", () => {
      const game = sitAndGo();
      game.tableName = "Renamed";

      resaveGame(game, () => assert.fail("the whole table is saved"));

      assert.equal(loadSavedGame(game.id)?.tableName, "Renamed");
    });

    it("makes the change to the save of a table in the middle of a hand", () => {
      const game = sitAndGo();
      saveGame(game);
      game.hand.phase = "flop";
      game.handNumber = 8;

      resaveGame(game, (saved) => {
        saved.tableName = "Renamed";
      });

      const restored = loadSavedGame(game.id);
      assert.equal(restored?.tableName, "Renamed");
      assert.equal(restored?.handNumber, 7);
    });

    it("leaves a table in the middle of a hand without a save without one", () => {
      const game = sitAndGo();
      game.hand.phase = "flop";

      resaveGame(game, () => assert.fail("nothing to change"));

      assert.equal(existsSync(savedFile(game.id)), false);
    });

    it("logs a save it cannot write", async (t) => {
      const errors = t.mock.method(console, "error", () => {});
      const game = sitAndGo();
      await mkdir(`${savedFile(game.id)}.tmp`, { recursive: true });

      resaveGame(game, () => {});

      assert.match(
        String(errors.mock.calls[0]?.arguments[0]),
        /game save failed/,
      );
    });
  });

  describe("leaving memory", () => {
    it("saves a game between hands", () => {
      const game = sitAndGo();

      saveLeavingMemory(game);

      assert.equal(loadSavedGame(game.id)?.handNumber, 7);
    });

    it("keeps the last save of a game in the middle of a hand, and says so", (t) => {
      const warnings = t.mock.method(console, "warn", () => {});
      const game = sitAndGo();
      saveGame(game);
      game.handNumber = 8;
      game.hand.phase = "flop";

      saveLeavingMemory(game);

      assert.equal(loadSavedGame(game.id)?.handNumber, 7);
      assert.match(
        String(warnings.mock.calls[0]?.arguments[0]),
        /hand in progress lost/,
      );
    });

    it("keeps the last save of a game whose finished hand is not recorded yet", (t) => {
      t.mock.method(console, "warn", () => {});
      const game = createHeadsUpGame();
      saveGame(game);
      PokerGame.startHand(game);
      const seat = Number(spectatorView(game).hand.actingSeat);
      Actions.fold(game, { seat });
      PokerGame.processGameFlow(game);

      saveLeavingMemory(game);

      assert.equal(loadSavedGame(game.id)?.handNumber, 0);
    });

    it("passes over a table of a running MTT", (t) => {
      const warnings = t.mock.method(console, "warn", () => {});
      const game = PokerGame.createMttTable({
        tournamentId: "mtt1",
        tableName: "Table 1",
        startTime: "2026-01-01T00:00:00.000Z",
      });
      game.hand.phase = "flop";

      saveLeavingMemory(game);

      assert.equal(warnings.mock.callCount(), 0);
    });

    it("logs a game it cannot save", async (t) => {
      const errors = t.mock.method(console, "error", () => {});
      const notADirectory = join(dataDir, "file");
      await writeFile(notADirectory, "");
      process.env.DATA_DIR = notADirectory;

      saveLeavingMemory(sitAndGo());

      assert.match(
        String(errors.mock.calls[0]?.arguments[0]),
        /game save failed/,
      );
    });
  });
});
