import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as Game from "../../../../src/backend/poker/game.js";
import * as HandHistory from "../../../../src/backend/poker/hand-history/index.js";
import {
  dealRunoutStreet,
  finishCollectBets,
  openTurn,
} from "../../../../src/backend/poker/game-flow.js";
import { processPokerAction } from "../../../../src/backend/websocket-handler.js";
import * as Seat from "../../../../src/backend/poker/seat.js";
import { actForAbsentPlayer } from "../../../../src/backend/poker/game-runtime-helpers.js";
import { createHeadsUpGame, spectatorView } from "../test-helpers.js";

describe("recording a player's action", () => {
  /** @type {import('../../../../src/backend/poker/game.js').Game} */
  let game;

  afterEach(() => {
    Game.stopGameTick(game);
    HandHistory.clearRecorder(game.id);
  });

  it("records going all-in as the raise it makes, marked all-in", () => {
    game = createHeadsUpGame();
    Game.startHand(game);
    openTurn(game);
    const { hand, seats } = spectatorView(game);
    const acting = seats[hand.actingSeat];
    assert.ok(acting && !acting.empty);
    const stack = acting.stack + acting.bet;

    processPokerAction(game, acting.player, { action: "allIn" });

    const actions = HandHistory.captureHand(game).rounds.flatMap(
      (round) => round.actions,
    );
    assert.deepEqual(actions.at(-1), {
      action_number: actions.length,
      player_id: acting.player.id,
      action: "Raise",
      amount: stack / 100,
      is_allin: true,
    });
    assert.deepEqual(game.tableLog.at(-1), {
      id: game.tableLog.length,
      seat: hand.actingSeat,
      name: undefined,
      kind: "action",
      action: "raise",
      amount: stack,
      allIn: true,
    });
  });
});

describe("logging play at the table", () => {
  /** @type {import('../../../../src/backend/poker/game.js').Game} */
  let game;

  afterEach(() => {
    Game.stopGameTick(game);
    HandHistory.clearRecorder(game.id);
  });

  it("starts each hand with its number, then logs what each player does", () => {
    game = createHeadsUpGame();
    game.seats[0] = Seat.occupied({ id: "player1", name: "Alice" }, 10000);
    Game.startHand(game);
    openTurn(game);
    const { seats } = spectatorView(game);
    const alice = seats[0];
    const bob = seats[2];
    assert.ok(alice && !alice.empty && bob && !bob.empty);

    processPokerAction(game, alice.player, { action: "call" });
    openTurn(game);
    processPokerAction(game, bob.player, { action: "check" });

    assert.deepEqual(game.tableLog, [
      { id: 1, kind: "hand", handNumber: 1 },
      {
        id: 2,
        kind: "action",
        seat: 0,
        name: "Alice",
        action: "call",
        amount: game.blinds.big,
        allIn: false,
      },
      { id: 3, kind: "action", seat: 2, name: undefined, action: "check" },
    ]);
  });

  /** Alice on the button acts first, then Bob. */
  function startAliceAndBob(aliceStack = 10000) {
    game = createHeadsUpGame();
    game.seats[0] = Seat.occupied({ id: "alice", name: "Alice" }, aliceStack);
    game.seats[2] = Seat.occupied({ id: "bob", name: "Bob" }, 10000);
    Game.startHand(game);
    openTurn(game);
    const alice = Seat.occupiedAt(game.seats, 0).player;
    const bob = Seat.occupiedAt(game.seats, 2).player;
    return { alice, bob };
  }

  it("logs the board as it is dealt, and the pot the last player left takes", () => {
    const { alice, bob } = startAliceAndBob();
    processPokerAction(game, alice, { action: "call" });
    openTurn(game);
    processPokerAction(game, bob, { action: "check" });
    finishCollectBets(game);
    openTurn(game);
    processPokerAction(game, bob, { action: "fold" });

    assert.deepEqual(game.tableLog.slice(-3), [
      {
        id: game.tableLog.length - 2,
        kind: "board",
        street: "flop",
        cards: game.board.cards,
      },
      {
        id: game.tableLog.length - 1,
        kind: "action",
        seat: 2,
        name: "Bob",
        action: "fold",
      },
      {
        id: game.tableLog.length,
        kind: "win",
        seat: 0,
        name: "Alice",
        amount: 2 * game.blinds.big,
        hand: undefined,
        pot: undefined,
      },
    ]);

    processPokerAction(game, alice, { action: "showBothCards" });

    assert.deepEqual(game.tableLog.at(-1), {
      id: game.tableLog.length,
      seat: 0,
      name: "Alice",
      kind: "show",
      cards: Seat.occupiedAt(game.seats, 0).cards,
    });
  });

  it("logs each street of a runout, then the winning hand, leaving out an uncalled bet", () => {
    const { alice, bob } = startAliceAndBob(20000);
    game.seats[0].cards = ["As", "Ah"];
    game.seats[2].cards = ["2c", "3d"];
    game.deck = ["Ac", "Kd", "9h", "7s", "Jh"];
    processPokerAction(game, alice, { action: "allIn" });
    openTurn(game);
    processPokerAction(game, bob, { action: "call" });
    finishCollectBets(game);
    for (let street = 0; street < 4; street++) dealRunoutStreet(game);

    const boards = game.tableLog.filter((entry) => entry.kind === "board");
    assert.deepEqual(
      boards.map(({ street, cards }) => [street, cards.length]),
      [
        ["flop", 3],
        ["turn", 4],
        ["river", 5],
      ],
    );
    assert.deepEqual(
      game.tableLog
        .filter((entry) => entry.kind === "show" || entry.kind === "win")
        .map(({ kind, name }) => `${name} ${kind}`),
      ["Alice show", "Bob show", "Alice win"],
    );
    assert.deepEqual(
      game.tableLog.filter((entry) => entry.kind === "win"),
      [
        {
          id: game.tableLog.length,
          kind: "win",
          seat: 0,
          name: "Alice",
          amount: 20000,
          hand: "Three As",
          pot: undefined,
        },
      ],
    );
  });

  it("logs a win for each pot, naming the pot", () => {
    game = createHeadsUpGame();
    game.seats[0] = Seat.occupied({ id: "alice", name: "Alice" }, 20000);
    game.seats[2] = Seat.occupied({ id: "bob", name: "Bob" }, 10000);
    game.seats[4] = Seat.occupied({ id: "carol", name: "Carol" }, 5000);
    Game.startHand(game);
    openTurn(game);
    game.seats[0].cards = ["As", "Ah"];
    game.seats[2].cards = ["2c", "3d"];
    game.seats[4].cards = ["4c", "5d"];
    game.deck = ["Ac", "Kd", "9h", "7s", "Jh"];
    for (const action of ["allIn", "call", "call"]) {
      if (action === "call") openTurn(game);
      const { hand, seats } = spectatorView(game);
      const acting = seats[hand.actingSeat];
      assert.ok(acting && !acting.empty);
      processPokerAction(game, acting.player, { action });
    }
    finishCollectBets(game);
    for (let street = 0; street < 4; street++) dealRunoutStreet(game);

    assert.deepEqual(
      game.tableLog
        .filter((entry) => entry.kind === "win")
        .map(({ name, amount, pot }) => ({ name, amount, pot })),
      [
        { name: "Alice", amount: 15000, pot: { index: 0, count: 2 } },
        { name: "Alice", amount: 10000, pot: { index: 1, count: 2 } },
      ],
    );
  });

  it("logs the fold the clock makes for a player who did not act", () => {
    game = createHeadsUpGame();
    Game.startHand(game);
    openTurn(game);
    const { hand } = spectatorView(game);

    actForAbsentPlayer(game, hand.actingSeat);

    assert.deepEqual(game.tableLog.at(-1), {
      id: game.tableLog.length,
      kind: "action",
      seat: hand.actingSeat,
      name: undefined,
      action: "fold",
    });
  });
});

describe("recording who is at the table", () => {
  /** @type {import('../../../../src/backend/poker/game.js').Game} */
  let game;

  afterEach(() => {
    Game.stopGameTick(game);
    HandHistory.clearRecorder(game.id);
  });

  it("marks whether each player at the table sat out of the hand", () => {
    game = createHeadsUpGame();
    game.seats[1] = Seat.occupied({ id: "player3" }, 5000, true);
    Game.startHand(game);

    const players = HandHistory.captureHand(game).players.map(
      ({ id, is_sitting_out }) => ({ id, is_sitting_out }),
    );

    assert.deepEqual(players, [
      { id: "player1", is_sitting_out: false },
      { id: "player3", is_sitting_out: true },
      { id: "player2", is_sitting_out: false },
    ]);
  });

  it("lists a player sitting out without chips", () => {
    game = createHeadsUpGame();
    game.seats[1] = Seat.occupied({ id: "player3" }, 0, true);
    Game.startHand(game);

    const [, waiting] = HandHistory.captureHand(game).players;

    assert.equal(waiting?.id, "player3");
    assert.equal(waiting?.starting_stack, 0);
    assert.equal(waiting?.is_sitting_out, true);
  });
});
