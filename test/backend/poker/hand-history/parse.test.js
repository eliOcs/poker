import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseRecordedHand } from "../../../../src/backend/poker/hand-history/parse.js";

const MAX_SAFE_DOLLARS = Number.MAX_SAFE_INTEGER / 100;

function foldedHand() {
  return {
    game_number: "g-1",
    table_size: 6,
    dealer_seat: 1,
    small_blind_amount: 1,
    big_blind_amount: 2,
    ante_amount: 0,
    players: [
      { id: "p1", seat: 1, name: "Alice", starting_stack: 100 },
      { id: "p2", seat: 2, name: "Bob", starting_stack: 100 },
    ],
    rounds: [
      {
        id: 0,
        street: "Preflop",
        actions: [
          { action_number: 1, player_id: "p1", action: "Post SB", amount: 1 },
          { action_number: 2, player_id: "p2", action: "Post BB", amount: 2 },
          { action_number: 3, player_id: "p1", action: "Fold" },
        ],
      },
    ],
    pots: [
      {
        number: 0,
        amount: 3,
        player_wins: [{ player_id: "p2", win_amount: 3, contributed_rake: 0 }],
      },
    ],
  };
}

const sittingOut = {
  id: "p3",
  seat: 3,
  name: "Carol",
  starting_stack: 100,
  is_sitting_out: true,
};

/** @param {unknown[]} cards */
function flop(cards) {
  return { id: 1, street: "Flop", cards, actions: [] };
}

const sitAndGoInfo = {
  tournament_number: "g",
  name: "Sit & Go",
  start_date_utc: "2026-02-07T08:00:00.000Z",
  currency: "USD",
  buyin_amount: 10,
  fee_amount: 0,
  initial_stack: 5000,
  type: "SnG",
  speed: { type: "turbo", round_time: 10 },
};

/**
 * Matches an error that names the field at this path.
 * @param {string} path
 */
function at(path) {
  return new RegExp(`→ at ${RegExp.escape(path)}$`, "m");
}

/**
 * @param {(hand: any) => void} change
 * @param {string} [gameId]
 */
function parseChanged(change, gameId = "g") {
  const hand = foldedHand();
  change(hand);
  return parseRecordedHand(hand, gameId);
}

/** @type {[string, (hand: any) => void, RegExp][]} */
const REFUSED = [
  [
    "a player that is not an object",
    (h) => (h.players[0] = "p1"),
    at("players[0]"),
  ],
  ["players that are not a list", (h) => (h.players = {}), at("players")],
  [
    "a player without an id",
    (h) => (h.players[0].id = ""),
    at("players[0].id"),
  ],
  [
    "a table name that is not text",
    (h) => (h.table_name = 5),
    at("table_name"),
  ],
  [
    "an action numbered below 1",
    (h) => (h.rounds[0].actions[0].action_number = 0),
    at("rounds[0].actions[0].action_number"),
  ],
  [
    "a negative stack",
    (h) => (h.players[0].starting_stack = -1),
    at("players[0].starting_stack"),
  ],
  [
    "a stack beyond whole cents",
    (h) => (h.players[0].starting_stack = MAX_SAFE_DOLLARS * 2),
    at("players[0].starting_stack"),
  ],
  [
    "a player name that is not text",
    (h) => (h.players[0].name = 5),
    at("players[0].name"),
  ],
  [
    "a start time that is not a timestamp",
    (h) => (h.start_date_utc = "yesterday"),
    at("start_date_utc"),
  ],
  [
    "a start time on a day the month lacks",
    (h) => (h.start_date_utc = "2026-02-30T00:00:00Z"),
    at("start_date_utc"),
  ],
  [
    "a hand number beyond safe integers",
    (h) => (h.game_number = "g-9007199254740991"),
    /hand number out of safe integer range/,
  ],
  [
    "the same player twice",
    (h) => (h.players[1].id = "p1"),
    /duplicate player.id p1/,
  ],
  [
    "two players in one seat",
    (h) => (h.players[1].seat = 1),
    /invalid player.seat 1/,
  ],
  ["a single player", (h) => h.players.pop(), /fewer than 2 players dealt in/],
  [
    "a sitting-out flag that is not true or false",
    (h) => (h.players[1].is_sitting_out = "yes"),
    at("players[1].is_sitting_out"),
  ],
  [
    "an action by a player sitting out of the hand",
    (h) => {
      h.players.push(sittingOut);
      h.rounds[0].actions[2].player_id = "p3";
    },
    /action by p3, who was not dealt in/,
  ],
  [
    "a single player dealt in",
    (h) => (h.players[1].is_sitting_out = true),
    /fewer than 2 players dealt in/,
  ],
  [
    "an action by someone not at the table",
    (h) => (h.rounds[0].actions[2].player_id = "p9"),
    /action by p9, who was not dealt in/,
  ],
  [
    "an unknown action",
    (h) => (h.rounds[0].actions[2].action = "Dance"),
    at("rounds[0].actions[2].action"),
  ],
  [
    "an amount on a fold",
    (h) => (h.rounds[0].actions[2].amount = 1),
    at("rounds[0].actions[2].amount"),
  ],
  [
    "an unknown street",
    (h) => (h.rounds[0].street = "Ocean"),
    at("rounds[0].street"),
  ],
  [
    "the same street twice",
    (h) => h.rounds.push({ ...h.rounds[0], id: 1 }),
    /duplicate street/,
  ],
  ["no rounds", (h) => (h.rounds = []), at("rounds")],
  [
    "a pot won by someone not at the table",
    (h) => (h.pots[0].player_wins[0].player_id = "p9"),
    /pot won by p9, who was not dealt in/,
  ],
  [
    "a pot paid out differently from its amount",
    (h) => (h.pots[0].player_wins[0].win_amount = 2),
    /pot payouts do not match pot amount/,
  ],
  [
    "a limit other than no-limit",
    (h) => (h.bet_limit = { bet_type: "PL" }),
    at("bet_limit.bet_type"),
  ],
  [
    "an unknown tournament type",
    (h) => (h.tournament_info = { ...sitAndGoInfo, type: "Freeroll" }),
    at("tournament_info.type"),
  ],
  [
    "a level time that is not positive",
    (h) =>
      (h.tournament_info = {
        ...sitAndGoInfo,
        speed: { type: "turbo", round_time: 0 },
      }),
    /speed.round_time/,
  ],
  [
    "a tournament flag that is not true or false",
    (h) => (h.tournament = "yes"),
    at("tournament"),
  ],
  [
    "tournament details on a hand marked not a tournament",
    (h) =>
      Object.assign(h, { tournament: false, tournament_info: sitAndGoInfo }),
    /inconsistent tournament_info/,
  ],
  [
    "a hand marked a tournament without its details",
    (h) => (h.tournament = true),
    /missing tournament_info/,
  ],
  ["an unknown game", (h) => (h.game_type = "Omaha"), at("game_type")],
  [
    "a player putting in more than their stack",
    (h) => (h.players[1].starting_stack = 1),
    /p2 contributions exceed starting_stack/,
  ],
  [
    "a raise below what the player already put in",
    (h) =>
      (h.rounds[0].actions[2] = {
        action_number: 3,
        player_id: "p2",
        action: "Raise",
        amount: 1,
      }),
    /decreases commitment/,
  ],
  [
    "pots that do not add up to what was put in",
    (h) => (h.pots[0].amount = h.pots[0].player_wins[0].win_amount = 4),
    /recorded pots \(400\) do not match contributions \(300\)/,
  ],
  [
    "no money put in",
    (h) => {
      h.rounds[0].actions = [
        { action_number: 1, player_id: "p1", action: "Fold" },
      ];
      h.pots = [];
    },
    /no recorded contributions/,
  ],
  [
    "a big blind of nothing",
    (h) => (h.big_blind_amount = 0),
    /big_blind_amount must be positive/,
  ],
  [
    "a small blind above the big blind",
    (h) => (h.small_blind_amount = 3),
    /invalid small_blind_amount/,
  ],
  [
    "a board card that is not a card",
    (h) => h.rounds.push(flop(["Zz", "2c", "3d"])),
    at("rounds[1].cards[0]"),
  ],
  [
    "a card that is not text",
    (h) => h.rounds.push(flop([7, "2c", "3d"])),
    at("rounds[1].cards[0]"),
  ],
  [
    "a flop of two cards",
    (h) => h.rounds.push(flop(["2c", "3d"])),
    at("rounds[1].cards"),
  ],
  [
    "board cards before the flop",
    (h) => (h.rounds[0].cards = ["2c"]),
    at("rounds[0].cards"),
  ],
  [
    "dealt cards without their cards",
    (h) =>
      h.rounds[0].actions.push({
        action_number: 4,
        player_id: "p1",
        action: "Dealt Cards",
      }),
    at("rounds[0].actions[3].cards"),
  ],
  [
    "shown cards that show nothing",
    (h) =>
      h.rounds[0].actions.push({
        action_number: 4,
        player_id: "p1",
        action: "Shows Cards",
        cards: [],
      }),
    at("rounds[0].actions[3].cards"),
  ],
  [
    "shown cards beyond the two a player holds",
    (h) =>
      h.rounds[0].actions.push({
        action_number: 4,
        player_id: "p1",
        action: "Shows Cards",
        cards: ["As", "Ks", "Qs"],
      }),
    at("rounds[0].actions[3].cards"),
  ],
  [
    "a deal of one card",
    (h) =>
      h.rounds[0].actions.push({
        action_number: 4,
        player_id: "p1",
        action: "Dealt Cards",
        cards: ["As"],
      }),
    at("rounds[0].actions[3].cards"),
  ],
  [
    "an all-in flag on a fold",
    (h) => (h.rounds[0].actions[2].is_allin = false),
    at("rounds[0].actions[2].is_allin"),
  ],
  [
    "cards on a fold",
    (h) => (h.rounds[0].actions[2].cards = ["As"]),
    at("rounds[0].actions[2].cards"),
  ],
  [
    "cards on a blind",
    (h) => (h.rounds[0].actions[0].cards = ["As"]),
    at("rounds[0].actions[0].cards"),
  ],
  [
    "an all-in flag that is not true or false",
    (h) => (h.rounds[0].actions[0].is_allin = "yes"),
    /is_allin/,
  ],
  [
    "winning cards that are not a list",
    (h) => (h.pots[0].winning_cards = "AsKs"),
    /winning_cards/,
  ],
  [
    "winnings beyond safe integers",
    (h) => {
      for (const player of h.players) player.starting_stack = MAX_SAFE_DOLLARS;
      h.pots[0].player_wins[0].win_amount = MAX_SAFE_DOLLARS;
      h.pots[0].amount = MAX_SAFE_DOLLARS;
      h.rounds[0].actions[1].amount = MAX_SAFE_DOLLARS - 1;
    },
    /overflow/,
  ],
];

describe("parsing a recorded hand", () => {
  it("reads a hand as recorded", () => {
    const hand = parseRecordedHand(foldedHand(), "g");

    assert.equal(hand.handNumber, 1);
    assert.equal(hand.dealer_seat, 0);
    assert.deepEqual(hand.players[1], {
      id: "p2",
      seat: 1,
      name: "Bob",
      starting_stack: 10000,
    });
  });

  it("reads a player sitting out of the hand", () => {
    const hand = parseChanged((h) => h.players.push(sittingOut));

    assert.deepEqual(hand.players[2], {
      id: "p3",
      seat: 2,
      name: "Carol",
      starting_stack: 10000,
      is_sitting_out: true,
    });
  });

  it("refuses a hand from another game", () => {
    assert.throws(
      () => parseChanged(() => {}, "other"),
      /game_number g-1 does not belong to game other/,
    );
  });

  it("refuses a hand that is not an object", () => {
    assert.throws(() => parseRecordedHand([], "g"), /invalid hand/);
  });

  for (const [what, change, error] of REFUSED) {
    it(`refuses ${what}`, () => {
      assert.throws(() => parseChanged(change), error);
    });
  }

  it("reads what a hand may leave out: ante, rake, tournament and game type", () => {
    const hand = parseChanged((h) => {
      delete h.ante_amount;
      delete h.pots[0].player_wins[0].contributed_rake;
      h.tournament = false;
      h.game_type = "Holdem";
    });

    assert.equal(hand.ante_amount, 0);
    assert.equal(hand.pots[0]?.player_wins[0]?.contributed_rake, 0);
    assert.equal(hand.tournament, false);
  });

  it("accepts a hand recording its board, deals, shows, all-ins and winning cards", () => {
    const hand = parseChanged((h) => {
      h.rounds.push(flop(["2c", "3d", "4h"]));
      h.rounds[0].actions.push(
        {
          action_number: 4,
          player_id: "p1",
          action: "Dealt Cards",
          cards: ["As", "Kd"],
        },
        {
          action_number: 5,
          player_id: "p1",
          action: "Shows Cards",
          cards: ["As"],
        },
        { action_number: 6, player_id: "p2", action: "Mucks Cards" },
      );
      h.rounds[0].actions[1].is_allin = false;
      h.pots[0].winning_cards = ["As", "Ah", "Kd", "Qc", "9h"];
    });

    assert.equal(hand.rounds.length, 2);
  });

  it("accepts a pot that names no winning cards", () => {
    const hand = parseChanged((h) => (h.pots[0].winning_cards = null));

    assert.equal(hand.pots.length, 1);
  });

  for (const type of ["turbo", "Turbo"]) {
    it(`reads the tournament speed recorded as ${type}`, () => {
      const hand = parseChanged(
        (h) =>
          (h.tournament_info = {
            ...sitAndGoInfo,
            speed: { ...sitAndGoInfo.speed, type },
          }),
      );

      assert.equal(hand.tournament_info?.speed.type, "turbo");
    });
  }

  it("refuses a tournament speed it does not know", () => {
    assert.throws(
      () =>
        parseChanged(
          (h) =>
            (h.tournament_info = {
              ...sitAndGoInfo,
              speed: { ...sitAndGoInfo.speed, type: "Hyper" },
            }),
        ),
      /unsupported Sit & Go speed: Hyper/,
    );
  });
});
