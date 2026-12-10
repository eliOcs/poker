import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as PokerGame from "../../src/backend/poker/game.js";
import * as Store from "../../src/backend/store.js";
import * as HandHistory from "../../src/backend/poker/hand-history/index.js";
import { createMttManager } from "../../src/backend/mtt.js";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import {
  createMttContext,
  createUser,
  entrantView,
  tournamentView,
} from "./mtt-test-context.js";
import { seatView, spectatorView } from "./poker/test-helpers.js";
import { applyGameAction } from "../../src/backend/websocket-handler.js";
import {
  TIMER_INTERVAL,
  TURN_PAUSE_MS,
} from "../../src/backend/poker/game-constants.js";

describe("mtt manager", () => {
  const ctx = createMttContext();
  beforeEach(() => ctx.setup());
  afterEach(() => ctx.teardown());

  /** @param {{ maxRebuys?: number }} [options] */
  function createTournament(options = {}) {
    const tournamentId = ctx.manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
      maxRebuys: 0,
      ...options,
    });
    ctx.manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
    return tournamentId;
  }

  /** @param {string} tournamentId */
  function firstTable(tournamentId) {
    const tournament = ctx.manager.getTournament(tournamentId);
    const game = tournament && ctx.games.get(tournament.tables[0].tableId);
    assert.ok(game);
    return game;
  }

  it("lets only the owner rename a tournament", () => {
    const tournamentId = createTournament();

    assert.throws(
      () => ctx.manager.renameTournament(tournamentId, "Mine", "p2"),
      /only the tournament owner can rename/,
    );
  });

  it("lets nobody rename a finished tournament", () => {
    const tournamentId = createTournament();
    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    tournament.status = "finished";

    assert.equal(
      ctx.manager.getTournamentView(tournamentId, "owner").actions.canRename,
      false,
    );
    assert.throws(
      () => ctx.manager.renameTournament(tournamentId, "Mine", "owner"),
      /a finished tournament keeps its name/,
    );
  });

  it("records its running tables' next hands under a new name", () => {
    const tournamentId = createTournament();
    ctx.manager.startTournament(tournamentId, "owner");
    const table = firstTable(tournamentId);

    ctx.manager.renameTournament(tournamentId, "Friday Night", "owner");
    HandHistory.startHand(table);

    assert.equal(
      HandHistory.captureHand(table).tournament_info?.name,
      "Friday Night",
    );
    HandHistory.clearRecorder(table.id);
  });

  it("lets players unregister only themselves, and only while registered", () => {
    const tournamentId = createTournament();

    assert.throws(
      () => ctx.manager.unregisterPlayer(tournamentId, "p2", "owner"),
      /cannot unregister another player/,
    );
    assert.throws(
      () => ctx.manager.unregisterPlayer(tournamentId, "p9", "p9"),
      /player is not registered/,
    );
  });

  it("refuses to start a tournament twice", () => {
    const tournamentId = createTournament();
    ctx.manager.startTournament(tournamentId, "owner");

    assert.throws(
      () => ctx.manager.startTournament(tournamentId, "owner"),
      /tournament already started/,
    );
  });

  it("shows a seated player's new name and avatar at their table", () => {
    const tournamentId = createTournament();
    ctx.manager.startTournament(tournamentId, "owner");
    const seatIndex = /** @type {number} */ (
      entrantView(ctx.manager, tournamentId, "p2").seatIndex
    );
    const user = createUser("p2", "Robert");

    /** @returns {{ name?: string, avatarRevision?: string }} */
    const seatedPlayer = () => ({
      ...seatView(firstTable(tournamentId), seatIndex).player,
    });

    ctx.manager.syncUser({ ...user, settings: { avatar: DEFAULT_AVATAR } });
    const withAvatar = seatedPlayer();
    ctx.manager.syncUser(user);
    const withoutAvatar = seatedPlayer();

    assert.equal(withAvatar.name, "Robert");
    assert.equal(typeof withAvatar.avatarRevision, "string");
    assert.equal(withoutAvatar.avatarRevision, undefined);
  });

  it("tells only the tournaments a player is in about their new name", () => {
    const theirs = createTournament();
    ctx.manager.createTournament({
      owner: createUser("other", "Other"),
      buyIn: 500,
      tableSize: 6,
    });
    ctx.tournamentBroadcasts = [];

    ctx.manager.syncUser(createUser("p2", "Robert"));

    assert.deepEqual(ctx.tournamentBroadcasts, [theirs]);
    assert.equal(entrantView(ctx.manager, theirs, "p2").name, "Robert");
  });

  it("leaves actions at other kinds of tables to the table", () => {
    const cashGame = PokerGame.create({ kind: "cash" });

    assert.equal(
      ctx.manager.handleTableAction({ id: "p2" }, cashGame, "rebuy"),
      false,
    );
  });

  it("leaves the cards of the hand after a show-or-muck choice on the table", (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const tournamentId = createTournament();
    ctx.manager.startTournament(tournamentId, "owner");
    const table = firstTable(tournamentId);
    /** @type {import("../../src/backend/poker/game.js").BroadcastHandler} */
    const broadcast = (message) => {
      if (message.type === "handEnded" && message.game.kind === "mtt") {
        ctx.manager.handleHandFinalized(message.game);
      }
      return { recipients: 0, maxPayloadBytes: 0 };
    };
    PokerGame.ensureGameTick(table, broadcast);
    t.after(() => PokerGame.stopGameTick(table));
    /** @param {number} handNumber */
    const waitForHand = (handNumber) => {
      for (let ticks = 0; ticks < 100; ticks++) {
        if (spectatorView(table).handNumber === handNumber) return;
        t.mock.timers.tick(TIMER_INTERVAL);
      }
      assert.fail(`hand ${handNumber} was never dealt`);
    };
    waitForHand(1);
    t.mock.timers.tick(TURN_PAUSE_MS);
    const actingSeat = Number(spectatorView(table).hand.actingSeat);
    const folder = table.seats[actingSeat];
    assert.ok(folder && !folder.empty);
    applyGameAction(table, folder.player, { action: "fold" }, broadcast);

    waitForHand(2);
    t.mock.timers.tick(4 * TIMER_INTERVAL);

    assert.equal(spectatorView(table).handNumber, 2);
    assert.equal(seatView(table, actingSeat).cards.length, 2);
  });

  it("holds a late entrant until a pending rebuy decision is made", () => {
    const tournamentId = createTournament({ maxRebuys: 1 });
    ctx.manager.startTournament(tournamentId, "owner");
    const game = firstTable(tournamentId);
    const busted = game.seats.find(
      (seat) => !seat.empty && seat.player.id === "p2",
    );
    assert.ok(busted && !busted.empty);
    busted.stack = 0;
    ctx.manager.handleHandFinalized(game);

    ctx.manager.registerPlayer(tournamentId, createUser("p3", "Carol"));
    const held = entrantView(ctx.manager, tournamentId, "p3").status;
    ctx.manager.handleTableAction(busted.player, game, "leave");

    assert.equal(held, "registered");
    assert.equal(entrantView(ctx.manager, tournamentId, "p3").status, "seated");
  });
});

describe("mtt manager clock", () => {
  beforeEach(() => {
    Store._reset();
    Store.initialize(":memory:");
  });
  afterEach(() => Store.close());

  it("ticks a running tournament on its own timer", (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const manager = createMttManager({ games: new Map() });
    const tournamentId = manager.createTournament({
      owner: createUser("owner", "Owner"),
      buyIn: 500,
      tableSize: 6,
    });
    manager.registerPlayer(tournamentId, createUser("p2", "Bob"));
    manager.startTournament(tournamentId, "owner");
    const before = tournamentView(manager, tournamentId).timeToNextLevel;

    t.mock.timers.tick(1000);

    assert.equal(
      tournamentView(manager, tournamentId).timeToNextLevel,
      before - 1,
    );
    manager.close();
  });
});
