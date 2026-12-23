import { describe, it } from "node:test";
import assert from "node:assert";
import * as Actions from "../../../src/backend/poker/actions.js";
import * as Seat from "../../../src/backend/poker/seat.js";
import playerView from "../../../src/backend/poker/player-view.js";
import { createBotTable } from "../../../src/backend/bot-table.js";
import { seatIndex } from "../../../src/backend/poker/seat-index.js";

const LEARNER = { id: "learner1", name: "Alex" };

describe("bot table rules", () => {
  it("deals only while every seat plays", () => {
    const game = createBotTable(LEARNER);
    assert.strictEqual(Actions.canDealHand(game), true);

    Seat.sitOut(game.seats[0]);

    assert.strictEqual(Actions.canDealHand(game), false);
  });

  it("deals with empty seats, as long as every player in a seat plays", () => {
    const game = createBotTable(LEARNER);
    game.seats = game.seats.map((seat, index) =>
      index === 0 || index === 3 ? seat : Seat.empty(),
    );
    assert.strictEqual(Actions.canDealHand(game), true);

    Seat.sitOut(game.seats[0]);

    assert.strictEqual(Actions.canDealHand(game), false);
  });

  it("preserves variable stacks between hands and tops up stacks below 20 BB to 100 BB", () => {
    const game = createBotTable(LEARNER);
    const stacks = [0, 2000, 10000, 17500, 1999, 100];
    game.seats.forEach((seat, index) => {
      /** @type {any} */ (seat).stack = stacks[index];
    });

    Actions.endHand(game);

    const view = playerView(game, LEARNER);
    assert.deepStrictEqual(
      view.seats.map((seat) => !seat.empty && [seat.stack, seat.sittingOut]),
      [
        [10000, false],
        [2000, false],
        [10000, false],
        [17500, false],
        [10000, false],
        [10000, false],
      ],
    );
    const netBySeat = new Map(
      view.rankings.map((entry) => [entry.seatIndex, entry.netWinnings]),
    );
    assert.deepStrictEqual(
      [0, 1, 2, 3, 4, 5].map((index) => netBySeat.get(index)),
      [-10000, -8000, 0, 7500, -8001, -9900],
    );
  });

  it("lets nobody else sit, and the learner neither sit out nor give up the seat", () => {
    const game = createBotTable(LEARNER);
    game.seats[5] = Seat.empty();

    assert.throws(
      () => Actions.sit(game, { seat: 5, player: { id: "other", name: "Bo" } }),
      /bot tables are private/,
    );
    assert.throws(
      () => Actions.sitOut(game, { seat: 0 }),
      /no clock to sit out from/,
    );
    // Leaving ends the whole table (see the bot routes), never just the seat.
    Seat.sitOut(game.seats[0]);
    assert.throws(
      () => Actions.leave(game, { seat: 0 }),
      /cannot leave a bot table/,
    );
  });

  it("offers neither sharing, leaving nor chatting", () => {
    const game = createBotTable(LEARNER);
    delete game.countdown;
    // As when a disconnected learner is sat out
    Seat.sitOut(game.seats[0]);

    const seat = playerView(game, LEARNER).seats[0];

    assert.deepStrictEqual(!seat.empty && seat.actions, [
      { action: "sitIn", cost: 0 },
    ]);
  });

  it("shows the learner the odds of each final hand, and only for their own cards", () => {
    const game = createBotTable(LEARNER);
    occupiedSeat(game, seatIndex(0)).cards = ["As", "Ks"];
    occupiedSeat(game, seatIndex(1)).cards = ["Qh", "Qd"];
    game.board.cards = ["Qs", "7d", "2s"];

    const [learnerSeat, botSeat] = playerView(game, LEARNER).seats;

    assert.ok(learnerSeat && !learnerSeat.empty && learnerSeat.isCurrentPlayer);
    assert.ok(learnerSeat.riverOdds?.flush);
    assert.ok(botSeat && !botSeat.empty && !("riverOdds" in botSeat));
  });

  it("stops showing the odds once the learner folds", () => {
    const game = createBotTable(LEARNER);
    const learner = occupiedSeat(game, seatIndex(0));
    learner.cards = ["As", "Ks"];
    learner.betting = "folded";

    const seat = playerView(game, LEARNER).seats[0];

    assert.ok(seat && !seat.empty && seat.isCurrentPlayer);
    assert.strictEqual(seat.riverOdds, undefined);
  });

  it("prices the learner's call against everything in the pot, dead money included", () => {
    const game = facingFlopBet(10000);

    const seat = playerView(game, LEARNER).seats[0];

    assert.ok(seat && !seat.empty && seat.isCurrentPlayer);
    assert.deepStrictEqual(seat.potOdds, { call: 1000, pot: 1700 });
  });

  it("prices an all-in call for less against only the chips it matches", () => {
    const game = facingFlopBet(400);

    const seat = playerView(game, LEARNER).seats[0];

    assert.ok(seat && !seat.empty && seat.isCurrentPlayer);
    assert.deepStrictEqual(seat.potOdds, { call: 400, pot: 1100 });
  });

  it("prices nothing while the learner owes nothing", () => {
    const game = facingFlopBet(10000);
    occupiedSeat(game, seatIndex(1)).bet = 0;
    game.hand.currentBet = 0;

    const seat = playerView(game, LEARNER).seats[0];

    assert.ok(seat && !seat.empty && seat.isCurrentPlayer);
    assert.strictEqual(seat.potOdds, undefined);
  });
});

/**
 * The learner put 300 in preflop with one bot, who now bets 1000 on the
 * flop; another bot folded after putting in 100.
 * @param {import('../../../src/backend/poker/types.js').Cents} learnerStack
 */
function facingFlopBet(learnerStack) {
  const game = createBotTable(LEARNER);
  const learner = occupiedSeat(game, seatIndex(0));
  learner.stack = learnerStack;
  learner.totalInvested = 300;
  const bettor = occupiedSeat(game, seatIndex(1));
  bettor.totalInvested = 300;
  bettor.bet = 1000;
  const folder = occupiedSeat(game, seatIndex(2));
  folder.totalInvested = 100;
  folder.betting = "folded";
  game.hand = {
    phase: "flop",
    collectedPot: 700,
    currentBet: 1000,
    lastRaiseSize: 1000,
    turn: { seat: seatIndex(0), open: true },
  };
  return game;
}

/**
 * @param {import('../../../src/backend/poker/game.js').Game} game
 * @param {import("../../../src/backend/poker/seat-index.js").SeatIndex} index
 */
function occupiedSeat(game, index) {
  const seat = game.seats[index];
  assert.ok(seat && !seat.empty);
  return seat;
}
