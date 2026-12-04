import { describe, it } from "node:test";
import assert from "node:assert";
import { riverOdds } from "../../../src/backend/poker/river-odds.js";
import { enumerateRiverOutcomes } from "../../../src/backend/poker/river-outcomes.js";
import { startingHands } from "../../../src/backend/poker/starting-hands.js";

/**
 * @typedef {import('../../../src/backend/poker/river-outcomes.js').ExampleCard} ExampleCard
 * @typedef {import('../../../src/backend/poker/hand-rankings.js').HandName} HandName
 */

/** @param {ExampleCard} card */
function show(card) {
  switch (card.kind) {
    case "dealt":
      return card.card;
    case "needed":
      return `${card.card}!`;
    case "rank":
      return `${card.rank}?`;
    case "suit":
      return `?${card.suit}`;
    case "any":
      return "?";
  }
}

/** @param {import('../../../src/backend/poker/river-odds.js').RiverOdds} odds */
function examples(odds) {
  return Object.fromEntries(
    Object.entries(odds).map(([name, { example }]) => [
      name,
      example.map(show).join(" "),
    ]),
  );
}

/** @param {import('../../../src/backend/poker/river-odds.js').RiverOdds} odds */
function totalProbability(odds) {
  return Object.values(odds).reduce(
    (sum, { probability }) => sum + probability,
    0,
  );
}

describe("river odds", () => {
  it("counts a flush draw on the flop as nine spades in 47 cards, twice", () => {
    const odds = riverOdds(["As", "Ks"], ["Qs", "7d", "2s"]);

    const anySpade = 1 - (38 / 47) * (37 / 46);
    const royal = 1 / 1081;
    const flush = /** @type {{ probability: number }} */ (odds.flush);
    assert.ok(Math.abs(flush.probability + royal - anySpade) < 1e-12);
    assert.strictEqual(odds["royal flush"]?.probability, royal);
    assert.ok(Math.abs(totalProbability(odds) - 1) < 1e-12);
  });

  it("leaves out the hands the board can no longer make", () => {
    const odds = riverOdds(["As", "Ks"], ["Qs", "7d", "2s"]);

    assert.strictEqual(odds["straight flush"], undefined);
    assert.strictEqual(odds["4 of a kind"], undefined);
    assert.strictEqual(odds["full house"], undefined);
  });

  it("shows each hand with the dealt cards and only what the rest must be", () => {
    const odds = riverOdds(["As", "Ks"], ["Qs", "7d", "2s"]);

    assert.deepStrictEqual(examples(odds), {
      "royal flush": "As Ks Qs Js! Ts!",
      flush: "As Ks Qs 2s ?s",
      straight: "As Ks Qs J? T?",
      "3 of a kind": "As A? A? Ks Qs",
      "2 pair": "As A? Ks K? Qs",
      pair: "As A? Ks Qs 7d",
      "high card": "As Ks Qs 7d ?",
    });
  });

  it("gives the made hand for certain on the river", () => {
    const odds = riverOdds(["7s", "7h"], ["7c", "Kd", "Kc", "2h", "3s"]);

    assert.deepStrictEqual(Object.keys(odds), ["full house"]);
    assert.strictEqual(odds["full house"]?.probability, 1);
    assert.deepStrictEqual(examples(odds), {
      "full house": "7s 7h 7c Kd Kc",
    });
  });

  it("orders a wheel from the five down to the ace", () => {
    const odds = riverOdds(["As", "2d"], ["3c", "4h", "5s", "9d"]);

    assert.strictEqual(examples(odds).straight, "5s 4h 3c 2d As");
  });

  it("weights every starting hand into the known odds of seven-card hands", () => {
    const sevenCardHands = {
      "royal flush": 4_324,
      "straight flush": 37_260,
      "4 of a kind": 224_848,
      "full house": 3_473_184,
      flush: 4_047_644,
      straight: 6_180_020,
      "3 of a kind": 6_461_620,
      "2 pair": 31_433_400,
      pair: 58_627_800,
      "high card": 23_294_460,
    };
    const allSevenCardHands = 133_784_560;
    const startingHandCount = 1326;

    /** @type {Record<string, number>} */
    const weighted = {};
    for (const { hand, cards } of startingHands()) {
      const combos = hand.length === 2 ? 6 : hand.endsWith("s") ? 4 : 12;
      for (const [name, { probability }] of Object.entries(
        riverOdds(cards, []),
      )) {
        weighted[name] =
          (weighted[name] ?? 0) + (combos * probability) / startingHandCount;
      }
    }

    for (const [name, count] of Object.entries(sevenCardHands)) {
      assert.ok(
        Math.abs((weighted[name] ?? 0) - count / allSevenCardHands) < 1e-12,
        name,
      );
    }
  });

  it("looks up preflop odds that match enumerating every board, in the real suits", () => {
    const holeCards =
      /** @type {[import('../../../src/backend/poker/deck.js').Card, import('../../../src/backend/poker/deck.js').Card]} */ ([
        "Kd",
        "Ac",
      ]);
    const enumerated = enumerateRiverOutcomes(holeCards, []);

    const odds = riverOdds(holeCards, []);

    for (const [name, outcome] of Object.entries(enumerated.hands)) {
      assert.strictEqual(
        odds[/** @type {HandName} */ (name)]?.probability,
        outcome.runouts / enumerated.runouts,
        name,
      );
    }
    assert.deepStrictEqual(examples(odds), {
      "royal flush": "Ac Kc! Qc! Jc! Tc!",
      "straight flush": "Kd Qd! Jd! Td! 9d!",
      "4 of a kind": "Ac A? A? A? Kd",
      "full house": "Ac A? A? Kd K?",
      flush: "Ac ?c ?c ?c ?c",
      straight: "Ac Kd Q? J? T?",
      "3 of a kind": "Ac A? A? Kd ?",
      "2 pair": "Ac A? Kd K? ?",
      pair: "Ac A? Kd ? ?",
      "high card": "Ac Kd ? ? ?",
    });
  });

  it("recomputes the odds asked for longest ago once 256 newer boards are kept", () => {
    const board = ["2c", "7d", "9h", "Js"];
    const rest = [..."23456789TJQKA"]
      .flatMap((rank) => [..."shdc"].map((suit) => `${rank}${suit}`))
      .filter((card) => !board.includes(card));
    const holeCards = rest.flatMap((first, index) =>
      rest.slice(index + 1).map((second) => [first, second]),
    );
    const [oldest, ...newer] = holeCards;
    const oddsOfOldest = () => riverOdds(oldest, board);
    const first = oddsOfOldest();
    assert.strictEqual(oddsOfOldest(), first);

    for (const cards of newer.slice(0, 256)) riverOdds(cards, board);

    assert.notStrictEqual(oddsOfOldest(), first);
    assert.deepStrictEqual(oddsOfOldest(), first);
  });
});
