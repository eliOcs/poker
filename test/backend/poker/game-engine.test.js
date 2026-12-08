import { describe, it } from "node:test";
import assert from "node:assert";
import * as PokerGame from "../../../src/backend/poker/game.js";
import * as Actions from "../../../src/backend/poker/actions.js";
import { applyGameAction } from "../../../src/backend/websocket-handler.js";
import {
  MUCK_TIMEOUT_TICKS,
  RUNOUT_DELAY_TICKS,
  TIMER_INTERVAL,
  TURN_PAUSE_MS,
} from "../../../src/backend/poker/game-constants.js";
import { CLOCK_DURATION_TICKS } from "../../../src/backend/poker/action-clock.js";
import {
  createGameWithPlayers,
  createHeadsUpGame,
  seatView,
  spectatorView,
} from "./test-helpers.js";

const COUNTDOWN_TICKS = 5;
const CLOCK_CALL_WAIT_TICKS = 60;
const NEXT_HAND_TICKS = 15;

/**
 * @param {import('../../../src/backend/poker/game.js').Game} game
 * @param {number} seatIndex
 */
function playerAt(game, seatIndex) {
  const seat = game.seats[seatIndex];
  assert.ok(seat && !seat.empty);
  return seat.player;
}

/**
 * @param {import('node:test').TestContext} t
 * @param {import('../../../src/backend/poker/game.js').Game} [game]
 */
function runTable(t, game = createGameWithPlayers()) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  /** @type {import('../../../src/backend/poker/game.js').BroadcastMessage[]} */
  const messages = [];
  /** @param {import('../../../src/backend/poker/game.js').BroadcastMessage} message */
  const broadcast = (message) => {
    messages.push(message);
    return { recipients: 0, maxPayloadBytes: 0 };
  };
  t.after(() => PokerGame.stopGameTick(game));

  /**
   * @param {number} seat
   * @param {string} action
   * @param {Record<string, unknown>} [args]
   */
  const act = (seat, action, args = {}) => {
    applyGameAction(game, playerAt(game, seat), { action, ...args }, broadcast);
  };
  /** @param {number} ms */
  const wait = (ms) => t.mock.timers.tick(ms);

  Actions.start(game);
  PokerGame.ensureGameTick(game, broadcast);
  wait(COUNTDOWN_TICKS * TIMER_INTERVAL);
  return { game, messages, act, wait, broadcast };
}

/**
 * The shows and mucks in each hand history the table emitted.
 * @param {import('../../../src/backend/poker/game.js').BroadcastMessage[]} messages
 */
function recordedCardChoices(messages) {
  return messages.flatMap((message) =>
    message.type === "handEnded"
      ? [
          message.historyHand.rounds
            .flatMap((round) => round.actions)
            .filter(({ action }) => /^(Shows|Mucks) Cards$/.test(action))
            .map(({ player_id, action }) => `${player_id} ${action}`),
        ]
      : [],
  );
}

describe("game engine", () => {
  it("opens the first turn after a pause", (t) => {
    const { game, wait } = runTable(t);

    const offersFold = () =>
      seatView(game, 0).actions.some(({ action }) => action === "fold");

    assert.equal(spectatorView(game).hand.actingSeat, 0);
    assert.equal(offersFold(), false);
    wait(TURN_PAUSE_MS);
    assert.equal(offersFold(), true);
  });

  it("folds a player facing a bet when the clock called on them runs out", (t) => {
    const { game, act, wait } = runTable(t);
    wait(CLOCK_CALL_WAIT_TICKS * TIMER_INTERVAL);
    act(2, "callClock");

    wait(CLOCK_DURATION_TICKS * TIMER_INTERVAL);

    assert.equal(seatView(game, 0).folded, true);
  });

  it("checks for a player owing nothing when the clock called on them runs out", (t) => {
    const { game, act, wait } = runTable(t);
    wait(TURN_PAUSE_MS);
    act(0, "call");
    wait(TURN_PAUSE_MS);
    act(2, "call");
    wait(CLOCK_CALL_WAIT_TICKS * TIMER_INTERVAL);
    act(0, "callClock");

    wait((CLOCK_DURATION_TICKS + RUNOUT_DELAY_TICKS) * TIMER_INTERVAL);

    assert.equal(seatView(game, 4).folded, false);
    assert.equal(spectatorView(game).hand.phase, "flop");
  });

  it("records a folded player's hand as mucked when they let the choice expire", (t) => {
    const { messages, act, wait } = runTable(t);
    wait(TURN_PAUSE_MS);
    act(0, "raise", { amount: 150 });
    wait(TURN_PAUSE_MS);
    act(2, "fold");
    wait(5 * TIMER_INTERVAL);
    act(4, "fold");
    wait(NEXT_HAND_TICKS * TIMER_INTERVAL);

    const handEnded = messages.find((message) => message.type === "handEnded");
    assert.ok(handEnded?.type === "handEnded" && handEnded.historyHand);
    const mucks = handEnded.historyHand.rounds
      .flatMap((round) => round.actions)
      .filter((action) => action.action === "Mucks Cards")
      .map((action) => action.player_id);
    assert.deepEqual(mucks, ["player2", "player1", "player3"]);
  });

  it("mucks an uncontested winner's cards once their choice expires with no hand to follow", (t) => {
    const { game, act, wait } = runTable(t, createHeadsUpGame());
    wait(TURN_PAUSE_MS);
    act(0, "raise", { amount: 150 });
    wait(TURN_PAUSE_MS);
    act(2, "sitOut");
    act(2, "fold");

    wait(MUCK_TIMEOUT_TICKS * TIMER_INTERVAL);

    assert.deepEqual(seatView(game, 0).cardChoice, {
      show: [false, false],
      open: false,
    });
  });

  /** @param {import('node:test').TestContext} t */
  function checkDownToLastRiverCheck(t) {
    const table = runTable(t, createHeadsUpGame());
    const { game, act, wait } = table;
    /** @param {number} seat @param {string} action */
    const actWhenOffered = (seat, action) => {
      while (!seatView(game, seat).actions.some((a) => a.action === action)) {
        wait(TURN_PAUSE_MS);
      }
      act(seat, action);
    };

    actWhenOffered(0, "call");
    actWhenOffered(2, "check");
    for (const street of ["flop", "turn", "river"]) {
      actWhenOffered(2, "check");
      assert.equal(spectatorView(game).hand.phase, street);
      if (street !== "river") actWhenOffered(0, "check");
    }
    return { ...table, lastCheck: () => actWhenOffered(0, "check") };
  }

  it("shows the hands down once the river is checked through", (t) => {
    const { game, wait, lastCheck } = checkDownToLastRiverCheck(t);

    lastCheck();
    wait(2 * TIMER_INTERVAL);

    assert.equal(typeof spectatorView(game).winnerMessage?.handRank, "string");
  });

  it("names no single winner when the pot is split", (t) => {
    const { game, wait, lastCheck } = checkDownToLastRiverCheck(t);
    game.board.cards = ["As", "Ks", "Qs", "Js", "Ts"];

    lastCheck();
    wait(2 * TIMER_INTERVAL);

    const { winnerMessage } = spectatorView(game);
    assert.equal(winnerMessage?.isSplit, true);
    assert.equal(winnerMessage && "playerName" in winnerMessage, false);
  });

  describe("hand history", () => {
    /** @param {import('node:test').TestContext} t */
    function winHeadsUpByFold(t) {
      const table = runTable(t, createHeadsUpGame());
      table.wait(TURN_PAUSE_MS);
      table.act(0, "raise", { amount: 150 });
      table.wait(TURN_PAUSE_MS);
      return table;
    }

    it("closes once every show-or-muck choice has expired when no hand follows", (t) => {
      const { messages, act, wait } = winHeadsUpByFold(t);
      act(2, "sitOut");
      act(2, "fold");

      assert.deepEqual(recordedCardChoices(messages), []);
      wait(MUCK_TIMEOUT_TICKS * TIMER_INTERVAL);

      assert.deepEqual(recordedCardChoices(messages), [
        ["player1 Mucks Cards", "player2 Mucks Cards"],
      ]);
    });

    it("records a show made while it waits for another player's choice", (t) => {
      const { messages, act, wait } = winHeadsUpByFold(t);
      act(2, "sitOut");
      act(2, "fold");

      act(0, "showBothCards");
      wait(MUCK_TIMEOUT_TICKS * TIMER_INTERVAL);

      assert.deepEqual(recordedCardChoices(messages), [
        ["player1 Shows Cards", "player2 Mucks Cards"],
      ]);
    });

    it("closes as soon as the last show-or-muck choice is made", (t) => {
      const { messages, act } = winHeadsUpByFold(t);
      act(2, "sitOut");
      act(2, "fold");

      act(0, "showBothCards");
      act(2, "muck");

      assert.deepEqual(recordedCardChoices(messages), [
        ["player1 Shows Cards", "player2 Mucks Cards"],
      ]);
    });

    it("waits for open choices when a player sitting out stops the next hand", (t) => {
      const { messages, act, wait } = winHeadsUpByFold(t);
      act(2, "fold");

      act(2, "sitOut");
      wait(MUCK_TIMEOUT_TICKS * TIMER_INTERVAL);

      assert.deepEqual(recordedCardChoices(messages), [
        ["player1 Mucks Cards", "player2 Mucks Cards"],
      ]);
    });

    it("records the choices the next hand's countdown cuts short as mucks", (t) => {
      const { messages, act, wait } = winHeadsUpByFold(t);
      act(2, "fold");

      wait(COUNTDOWN_TICKS * TIMER_INTERVAL);

      assert.deepEqual(recordedCardChoices(messages), [
        ["player1 Mucks Cards", "player2 Mucks Cards"],
      ]);
    });
  });

  it("names the tournament in the timer log of a multi-table tournament table", (t) => {
    const game = PokerGame.createMttTable({ tournamentId: "tournament-1" });
    const lines = [];
    t.mock.method(console, "log", (/** @type {string} */ line) => {
      lines.push(line);
    });

    t.mock.timers.enable({ apis: ["setInterval"] });
    t.after(() => PokerGame.stopGameTick(game));
    game.countdown = COUNTDOWN_TICKS;

    PokerGame.ensureGameTick(game, () => ({
      recipients: 0,
      maxPayloadBytes: 0,
    }));
    t.mock.timers.tick(TIMER_INTERVAL);

    assert.ok(lines.some((line) => line.includes("tournament-1")));
  });
});
