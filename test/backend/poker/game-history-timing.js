import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { setTimeout as delay } from "node:timers/promises";
import * as Game from "../../../src/backend/poker/game.js";
import * as HandHistory from "../../../src/backend/poker/hand-history/index.js";
import * as Store from "../../../src/backend/store.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import { TIMER_INTERVAL } from "../../../src/backend/poker/game-constants.js";
import {
  createHeadsUpGame,
  spectatorView,
  ticksUntilNextHandIsDue,
} from "./test-helpers.js";

/** Enough for an all-in runout to reach showdown and its choices to end. */
const HAND_SETTLE_TICKS = 20;

async function waitForHandHistoryFlush() {
  for (let i = 0; i < 200; i += 1) {
    if (
      Store.listPlayerTables("player1").length === 1 &&
      Store.listPlayerTables("player2").length === 1
    ) {
      return;
    }
    await delay(0);
  }

  throw new Error("hand history did not flush in time");
}

/**
 * @param {import('../../../src/backend/poker/game.js').Game} game
 */
function handsEndedWhenNextHandStarts(game) {
  /** @type {import('../../../src/backend/poker/game-hand-lifecycle.js').FinalizedHand[]} */
  const endedHands = [];
  /** @type {import('../../../src/backend/poker/game.js').BroadcastHandler} */
  const broadcast = (message) => {
    if (message.type === "handEnded") endedHands.push(message);
    return { recipients: 0, maxPayloadBytes: 0 };
  };
  Game.startHandAfterCountdown(game, broadcast);
  Game.ensureGameTick(game, broadcast);
  return endedHands;
}

describe("game history timing", () => {
  /** @type {import('../../../src/backend/poker/game.js').Game} */
  let game;

  beforeEach(() => {
    Store._reset();
    Store.initialize(":memory:");
    game = createHeadsUpGame();
    HandHistory.clearRecorder(game.id);
  });

  afterEach(() => {
    Game.stopGameTick(game);
    Store.close();
    HandHistory.clearRecorder(game.id);
  });

  it("defers hand history finalization until after the post-hand countdown", async () => {
    game.handNumber = 1;
    HandHistory.startHand(game);
    HandHistory.recordBlind(game.id, "player1", "sb", 25);

    game.hand = {
      phase: "flop",
      collectedPot: 50,
      currentBet: 0,
      lastRaiseSize: 0,
    };
    game.seats[2].betting = "folded";

    const finalized = Game.processGameFlow(game);

    assert.ok(spectatorView(game).winnerMessage, "the result should show");
    assert.strictEqual(finalized, undefined);
    assert.deepStrictEqual(await HandHistory.getAllHands(game.id), []);
    assert.strictEqual(ticksUntilNextHandIsDue(game), 5);
  });

  it("finalizes pending hand history when the next hand starts", async () => {
    game.handNumber = 1;
    HandHistory.startHand(game);
    HandHistory.recordBlind(game.id, "player1", "sb", 25);

    game.pendingHandHistory = [
      {
        potAmount: 75,
        winners: [0],
        winningHand: null,
        winningCards: null,
        awards: [{ seat: 0, amount: 75 }],
      },
    ];

    const [handData] = handsEndedWhenNextHandStarts(game);
    if (handData) {
      HandHistory.finalizeHand(
        game,
        handData.potResults,
        handData.handNumber,
      ).then((hand) => {
        Store.recordPlayerTableActivity(
          hand.players.map((player) => ({
            playerId: player.id,
            tableId: game.id,
            lastHandNumber: handData.handNumber,
            lastPlayedAt: hand.start_date_utc,
          })),
        );
      });
    }
    await waitForHandHistoryFlush();

    assert.strictEqual(spectatorView(game).handNumber, 2);
    assert.strictEqual((await HandHistory.getAllHands(game.id)).length, 1);
    assert.strictEqual(Store.listPlayerTables("player1").length, 1);
    assert.strictEqual(Store.listPlayerTables("player1")[0].tableId, game.id);
    assert.strictEqual(Store.listPlayerTables("player2").length, 1);
    assert.strictEqual(Store.listPlayerTables("player2")[0].tableId, game.id);

    const savedHand = await HandHistory.getHand(game.id, 1);
    assert.ok(savedHand);
    assert.strictEqual(savedHand.game_number, `${game.id}-1`);
  });

  it("includes historyHand with players and rounds in finalized hand data", () => {
    game.handNumber = 1;
    HandHistory.startHand(game);
    HandHistory.recordBlind(game.id, "player1", "sb", 25);
    HandHistory.recordBlind(game.id, "player2", "bb", 50);

    game.pendingHandHistory = [
      {
        potAmount: 75,
        winners: [0],
        winningHand: null,
        winningCards: null,
        awards: [{ seat: 0, amount: 75 }],
      },
    ];

    const [handData] = handsEndedWhenNextHandStarts(game);

    assert.ok(handData, "the previous hand should be reported ended");
    assert.ok(handData.historyHand, "finalized data must include historyHand");
    assert.ok(
      handData.historyHand.players.length > 0,
      "historyHand.players must not be empty",
    );
    assert.ok(
      handData.historyHand.rounds.length > 0,
      "historyHand.rounds must not be empty",
    );
  });

  it("reports the last Sit & Go hand for its history when the blinds alone end it", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const sitAndGo = Game.createTournament({ seats: 2 });
    sitAndGo.seats[0] = Seat.occupied({ id: "player1" }, 5);
    Seat.sitOut(sitAndGo.seats[0]);
    sitAndGo.seats[1] = Seat.occupied({ id: "player2" }, 10000);
    sitAndGo.handNumber = 1;
    sitAndGo.button = 1;

    const endedHands = handsEndedWhenNextHandStarts(sitAndGo);
    sitAndGo.seats[0].cards = ["7c", "2d"];
    sitAndGo.seats[1].cards = ["As", "Ah"];
    sitAndGo.deck = ["Kc", "Qd", "9h", "5s", "3c"];
    t.mock.timers.tick(HAND_SETTLE_TICKS * TIMER_INTERVAL);
    Game.stopGameTick(sitAndGo);
    HandHistory.clearRecorder(sitAndGo.id);

    assert.strictEqual(spectatorView(sitAndGo).tournament.winner, 1);
    assert.deepStrictEqual(
      sitAndGo.tableLog
        .filter((entry) => entry.kind === "place")
        .map(({ seat, place }) => [seat, place]),
      [
        [0, 2],
        [1, 1],
      ],
    );
    assert.deepStrictEqual(
      endedHands.map(({ historyHand }) => ({
        gameNumber: historyHand?.game_number,
        winners: historyHand?.pots.flatMap((pot) =>
          pot.player_wins.map((win) => win.player_id),
        ),
      })),
      [
        {
          gameNumber: `${sitAndGo.id}-2`,
          winners: ["player2", "player2"],
        },
      ],
    );
  });
});
