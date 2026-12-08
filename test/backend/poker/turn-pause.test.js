import { describe, it } from "node:test";
import assert from "node:assert";
import * as PokerGame from "../../../src/backend/poker/game.js";
import * as HandHistory from "../../../src/backend/poker/hand-history/index.js";
import {
  applyGameAction,
  processPokerAction,
} from "../../../src/backend/websocket-handler.js";
import {
  createGameWithPlayers,
  seatView,
  setupPreflop,
} from "./test-helpers.js";

const FIRST = { id: "player1" };
const broadcast = () => ({ recipients: 0, maxPayloadBytes: 0 });

/** Three-handed preflop: seat 0 acts first, then the blinds in seats 2 and 4. */
function dealtHand() {
  const game = createGameWithPlayers();
  HandHistory.clearRecorder(game.id);
  HandHistory.startHand(game);
  setupPreflop(game);
  return game;
}

/**
 * @param {import('../../../src/backend/poker/game.js').Game} game
 * @param {number} seatIndex
 */
function canBet(game, seatIndex) {
  return seatView(game, seatIndex).actions.some((action) =>
    ["fold", "check", "call"].includes(action.action),
  );
}

describe("turn pause", () => {
  it("opens each turn half a second after the action before it", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const game = dealtHand();
    PokerGame.ensureGameTick(game, broadcast);

    assert.strictEqual(canBet(game, 0), false);
    t.mock.timers.tick(500);
    assert.strictEqual(canBet(game, 0), true);

    applyGameAction(game, FIRST, { action: "call" }, broadcast);
    t.mock.timers.tick(499);
    assert.strictEqual(canBet(game, 2), false);
    t.mock.timers.tick(1);
    assert.strictEqual(canBet(game, 2), true);
    PokerGame.stopGameTick(game);
  });

  it("holds a queued pre-action until the pause has passed", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const game = dealtHand();
    PokerGame.ensureGameTick(game, broadcast);
    t.mock.timers.tick(500);
    const smallBlind = game.seats[2];
    assert.ok(smallBlind && !smallBlind.empty);
    smallBlind.preAction = { type: "checkFold" };

    applyGameAction(game, FIRST, { action: "raise", amount: 150 }, broadcast);
    const queued = seatView(game, 2);
    assert.ok(!queued.empty && !queued.folded);

    t.mock.timers.tick(500);
    const played = seatView(game, 2);
    assert.ok(!played.empty && played.folded);
    assert.strictEqual(canBet(game, 4), false);
    PokerGame.stopGameTick(game);
  });

  it("rejects a bet sent before the turn opens", () => {
    const game = dealtHand();

    assert.throws(
      () => processPokerAction(game, FIRST, { action: "call" }),
      /your turn has not started yet/,
    );
  });
});
