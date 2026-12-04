import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert";
import * as ActionClock from "../../src/backend/poker/action-clock.js";
import playerView from "../../src/backend/poker/player-view.js";
import * as Tournament from "../../src/shared/tournament.js";
import {
  createMttContext,
  createUser,
  tournamentView,
  entrantView,
  acceptedRebuys,
} from "./mtt-test-context.js";
import { offersRebuy, seatView, spectatorView } from "./poker/test-helpers.js";

describe("mtt rebuy clocks", () => {
  const ctx = createMttContext();
  beforeEach(() => ctx.setup());
  afterEach(() => ctx.teardown());

  /**
   * @param {{ playerCount?: number, tableSize?: number }} [options]
   */
  function createStartedTournament({ playerCount = 4, tableSize = 6 } = {}) {
    const owner = createUser("owner", "Owner");
    const tournamentId = ctx.manager.createTournament({
      owner,
      buyIn: 500,
      tableSize,
      maxRebuys: 1,
    });
    for (let index = 2; index <= playerCount; index += 1) {
      ctx.manager.registerPlayer(
        tournamentId,
        createUser(`p${index}`, `Player ${index}`),
      );
    }
    ctx.manager.startTournament(tournamentId, owner.id);

    const tournament = ctx.manager.getTournament(tournamentId);
    assert.ok(tournament);
    return { tournamentId, tournament };
  }

  /**
   * @param {import('../../src/backend/poker/game.js').Game} game
   * @param {number} seatIndex
   */
  function bustSeat(game, seatIndex) {
    const seat = game.seats[seatIndex];
    assert.ok(!seat.empty);
    seat.stack = 0;
    seat.sittingOut = true;
    return seat;
  }

  /**
   * @param {string} tournamentId
   * @param {number} ticks
   */
  function tickTournament(tournamentId, ticks) {
    for (let tick = 0; tick < ticks; tick += 1) {
      ctx.manager.tickTournament(tournamentId);
    }
  }

  it("shares the betting clock timing across every unresolved decision", () => {
    const { tournamentId, tournament } = createStartedTournament();
    const game = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(game);
    const caller = game.seats[0];
    const rebuyer = bustSeat(game, 1);
    const expiringPlayer = bustSeat(game, 2);
    assert.ok(!caller.empty);

    ctx.manager.handleHandFinalized(game);
    assert.equal(offersRebuy(game, 1), true);
    assert.equal(spectatorView(game).hand.actingTicks, 0);
    assert.equal(spectatorView(game).hand.clockRemaining, undefined);

    assert.throws(
      () => ctx.manager.handleTableAction(caller.player, game, "callClock"),
      /must wait 60 seconds/,
    );
    tickTournament(tournamentId, ActionClock.CLOCK_WAIT_TICKS - 1);
    assert.equal(
      playerView(game, caller.player).seats[0].actions.some(
        (action) => action.action === "callClock",
      ),
      false,
    );

    tickTournament(tournamentId, 1);
    assert.equal(
      spectatorView(game).hand.actingTicks,
      ActionClock.CLOCK_WAIT_TICKS,
    );
    assert.equal(
      playerView(game, caller.player).seats[0].actions.some(
        (action) => action.action === "callClock",
      ),
      true,
    );
    assert.equal(
      playerView(game, rebuyer.player).seats[1].actions.some(
        (action) => action.action === "callClock",
      ),
      false,
    );

    ctx.manager.handleTableAction(caller.player, game, "callClock");
    assert.equal(playerView(game, caller.player).hand.clockRemaining, 59);
    assert.throws(
      () => ctx.manager.handleTableAction(caller.player, game, "callClock"),
      /clock already called/,
    );

    ctx.manager.handleTableAction(rebuyer.player, game, "rebuy");
    expiringPlayer.disconnected = true;
    tickTournament(tournamentId, ActionClock.CLOCK_DURATION_TICKS - 2);
    assert.equal(playerView(game, caller.player).hand.clockRemaining, 1);

    expiringPlayer.disconnected = false;
    assert.equal(
      playerView(game, expiringPlayer.player).hand.clockRemaining,
      1,
    );
    tickTournament(tournamentId, 1);

    assert.equal(seatView(game, 1).player.id, rebuyer.player.id);
    assert.equal(seatView(game, 1).stack, Tournament.INITIAL_STACK);
    assert.equal(seatView(game, 2).empty, true);
    assert.equal(acceptedRebuys(ctx.manager, tournamentId), 1);
  });

  it("lets a player who has decided to rebuy call the clock on the others", () => {
    const { tournamentId, tournament } = createStartedTournament();
    const game = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(game);
    const rebuyer = bustSeat(game, 1);
    bustSeat(game, 2);
    ctx.manager.handleHandFinalized(game);

    ctx.manager.handleTableAction(rebuyer.player, game, "rebuy");
    tickTournament(tournamentId, ActionClock.CLOCK_WAIT_TICKS);

    assert.deepEqual(playerView(game, rebuyer.player).seats[1].actions, [
      { action: "callClock" },
      { action: "emote" },
      { action: "chat" },
    ]);
  });

  it("leaves ordinary actions, and leaving or calling the clock with nothing to decide, to the table", () => {
    const { tournament } = createStartedTournament();
    const game = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(game);
    const player = game.seats[0];
    assert.ok(!player.empty);

    for (const action of ["fold", "leave", "callClock"]) {
      assert.equal(
        ctx.manager.handleTableAction(player.player, game, action),
        false,
      );
    }
  });

  it("lets only seated players without an open decision call the rebuy clock", () => {
    const { tournament } = createStartedTournament();
    const game = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(game);
    const rebuyer = bustSeat(game, 1);
    ctx.manager.handleHandFinalized(game);

    assert.throws(
      () =>
        ctx.manager.handleTableAction(
          createUser("railbird"),
          game,
          "callClock",
        ),
      /must be seated to call clock/,
    );
    assert.throws(
      () => ctx.manager.handleTableAction(rebuyer.player, game, "callClock"),
      /cannot call clock on yourself/,
    );
  });

  it("starts an inactive clock at cutoff and advances the break concurrently", () => {
    const { tournamentId, tournament } = createStartedTournament();
    const game = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(game);
    const bustedSeat = bustSeat(game, 1);

    ctx.manager.handleHandFinalized(game);
    assert.equal(offersRebuy(game, 1), true);
    tournament.level = Tournament.BREAK_AFTER_LEVELS[0];
    tournament.levelTicks = Tournament.LEVEL_DURATION_TICKS - 1;

    ctx.manager.tickTournament(tournamentId);

    const breakStart = tournamentView(ctx.manager, tournamentId);
    assert.equal(breakStart.onBreak, true);
    assert.equal(breakStart.timeToNextLevel, breakStart.breakDurationTicks);
    assert.equal(playerView(game, bustedSeat.player).hand.clockRemaining, 59);

    ctx.manager.tickTournament(tournamentId);

    assert.equal(
      tournamentView(ctx.manager, tournamentId).timeToNextLevel,
      breakStart.breakDurationTicks - 1,
    );
    assert.equal(
      spectatorView(game).hand.clockRemaining,
      ActionClock.CLOCK_DURATION_TICKS - 2,
    );
    assert.equal(
      ctx.manager.handleTableAction(bustedSeat.player, game, "rebuy"),
      true,
    );
    assert.equal(seatView(game, 1).stack, Tournament.INITIAL_STACK);
  });

  it("does not restart an active clock when the rebuy period closes", () => {
    const { tournamentId, tournament } = createStartedTournament();
    const game = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(game);
    const caller = game.seats[0];
    bustSeat(game, 1);
    assert.ok(!caller.empty);

    ctx.manager.handleHandFinalized(game);
    tickTournament(tournamentId, ActionClock.CLOCK_WAIT_TICKS);
    ctx.manager.handleTableAction(caller.player, game, "callClock");
    assert.equal(offersRebuy(game, 1), true);

    tournament.level = Tournament.BREAK_AFTER_LEVELS[0];
    tournament.levelTicks = Tournament.LEVEL_DURATION_TICKS - 1;
    ctx.manager.tickTournament(tournamentId);

    assert.equal(tournamentView(ctx.manager, tournament.id).onBreak, true);
    assert.equal(
      spectatorView(game).hand.clockRemaining,
      ActionClock.CLOCK_DURATION_TICKS - 2,
    );
  });

  it("forces earlier decisions but offers no decision for the cutoff hand", () => {
    const { tournamentId, tournament } = createStartedTournament({
      playerCount: 7,
      tableSize: 6,
    });
    const earlierGame = ctx.games.get(tournament.tables[0].tableId);
    const cutoffGame = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(earlierGame);
    assert.ok(cutoffGame);
    const earlierBust = bustSeat(earlierGame, 1);
    const cutoffBust = bustSeat(cutoffGame, 1);

    cutoffGame.hand.phase = "turn";
    ctx.manager.handleHandFinalized(earlierGame);

    assert.equal(offersRebuy(earlierGame, 1), true);
    assert.equal(spectatorView(earlierGame).hand.clockRemaining, undefined);

    tournament.level = Tournament.BREAK_AFTER_LEVELS[0];
    tournament.levelTicks = Tournament.LEVEL_DURATION_TICKS - 1;
    ctx.manager.tickTournament(tournamentId);
    const lobby = tournamentView(ctx.manager, tournament.id);
    assert.equal(lobby.pendingBreak, true);
    assert.equal(lobby.entryPeriodOpen, false);
    assert.equal(
      spectatorView(earlierGame).hand.clockRemaining,
      ActionClock.CLOCK_DURATION_TICKS - 1,
    );

    cutoffGame.hand.phase = "waiting";
    ctx.manager.handleHandFinalized(cutoffGame);

    assert.equal(tournamentView(ctx.manager, tournament.id).onBreak, true);
    assert.equal(
      spectatorView(earlierGame).hand.clockRemaining,
      ActionClock.CLOCK_DURATION_TICKS - 1,
    );
    assert.equal(seatView(cutoffGame, 1).empty, true);
    assert.equal(
      entrantView(ctx.manager, tournament.id, cutoffBust.player.id).status,
      "eliminated",
    );
    assert.equal(
      entrantView(ctx.manager, tournament.id, earlierBust.player.id).status,
      "seated",
    );
  });

  it("expires decisions on a zero-chip table and then declares the winner", () => {
    const { tournamentId, tournament } = createStartedTournament({
      playerCount: 3,
      tableSize: 2,
    });
    const bustedGame = ctx.games.get(tournament.tables[0].tableId);
    assert.ok(bustedGame);
    const firstBusted = bustSeat(bustedGame, 0);
    bustSeat(bustedGame, 1);
    ctx.manager.handleHandFinalized(bustedGame);
    assert.equal(offersRebuy(bustedGame, 0), true);

    tournament.level = Tournament.BREAK_AFTER_LEVELS[0];
    tournament.levelTicks = Tournament.LEVEL_DURATION_TICKS - 1;
    ctx.manager.tickTournament(tournamentId);
    assert.equal(
      playerView(bustedGame, firstBusted.player).hand.clockRemaining,
      ActionClock.CLOCK_DURATION_TICKS - 1,
    );

    tickTournament(tournamentId, ActionClock.CLOCK_DURATION_TICKS - 1);

    assert.equal(seatView(bustedGame, 0).empty, true);
    assert.equal(tournamentView(ctx.manager, tournament.id).status, "finished");
    assert.equal(
      tournamentView(ctx.manager, tournamentId).standings.find(
        (entrant) => entrant.status === "winner",
      )?.finishPosition,
      1,
    );
  });

  it("ranks players busted at other tables by stack, then table, then seat, once the last decision expires", () => {
    const { tournamentId, tournament } = createStartedTournament({
      playerCount: 8,
      tableSize: 2,
    });
    const [decidingGame, winnerGame, evenGame, unevenGame] =
      tournament.tables.map(({ tableId }) => {
        const game = ctx.games.get(tableId);
        assert.ok(game);
        return game;
      });
    bustSeat(decidingGame, 0);
    bustSeat(decidingGame, 1);
    ctx.manager.handleHandFinalized(decidingGame);
    const busted = [
      bustSeat(winnerGame, 0),
      bustSeat(evenGame, 0),
      bustSeat(evenGame, 1),
      bustSeat(unevenGame, 0),
      bustSeat(unevenGame, 1),
    ].map((seat) => seat.player.id);
    const biggest = /** @type {string} */ (busted[4]);
    const entrant = tournament.entrants.get(biggest);
    assert.ok(entrant);
    entrant.stack *= 2;

    tournament.level = Tournament.BREAK_AFTER_LEVELS[0];
    tournament.levelTicks = Tournament.LEVEL_DURATION_TICKS - 1;
    tickTournament(tournamentId, ActionClock.CLOCK_DURATION_TICKS);

    assert.equal(tournamentView(ctx.manager, tournamentId).status, "finished");
    assert.deepEqual(
      [biggest, ...busted.slice(0, 4)].map(
        (playerId) =>
          entrantView(ctx.manager, tournamentId, playerId).finishPosition,
      ),
      [2, 3, 4, 5, 6],
    );
  });

  it("declares no winner until another table's all-in hand is over", () => {
    const { tournamentId, tournament } = createStartedTournament({
      playerCount: 4,
      tableSize: 2,
    });
    const bustedGame = ctx.games.get(tournament.tables[0].tableId);
    const playingGame = ctx.games.get(tournament.tables[1].tableId);
    assert.ok(bustedGame && playingGame);
    bustSeat(bustedGame, 0);
    bustSeat(bustedGame, 1);
    ctx.manager.handleHandFinalized(bustedGame);
    const allIn = playingGame.seats[0];
    assert.ok(!allIn.empty);
    allIn.stack = 0;
    playingGame.hand.phase = "turn";

    tournament.level = Tournament.BREAK_AFTER_LEVELS[0];
    tournament.levelTicks = Tournament.LEVEL_DURATION_TICKS - 1;
    tickTournament(tournamentId, ActionClock.CLOCK_DURATION_TICKS);

    assert.equal(seatView(bustedGame, 0).empty, true);
    assert.equal(tournamentView(ctx.manager, tournamentId).status, "running");

    playingGame.hand.phase = "waiting";
    ctx.manager.handleHandFinalized(playingGame);

    assert.equal(tournamentView(ctx.manager, tournamentId).status, "finished");
  });

  it("fails visibly when an open managed table has no game state", () => {
    const { tournamentId, tournament } = createStartedTournament();
    ctx.games.delete(tournament.tables[0].tableId);

    assert.throws(() => ctx.manager.tickTournament(tournamentId), {
      message: "managed tournament table not found",
    });
  });
});
