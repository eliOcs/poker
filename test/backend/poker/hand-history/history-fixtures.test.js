import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  readHandsFromFile,
  readRecordedHandsSync,
  writeHandToFile,
} from "../../../../src/backend/poker/hand-history/io.js";
import {
  filterHandForPlayer,
  getHandView,
} from "../../../../src/backend/poker/hand-history/view.js";
import { getHandReplay } from "../../../../src/backend/poker/hand-history/replay.js";
import { calculatePots } from "../../../../src/backend/poker/pots.js";
import HandRankings from "../../../../src/backend/poker/hand-rankings.js";
import { HISTORY_HANDS } from "../../../frontend/fixtures/history-hands.js";
import { CATALOG_HISTORY_HANDS } from "../../../frontend/fixtures/catalog-history-hands.js";

const ACTIONS_AFTER_FOLDING = new Set(["Shows Cards", "Mucks Cards"]);

/** @param {{ rounds: { actions: { player_id: string, action: string }[] }[] }} hand */
function foldedPlayers(hand) {
  const folded = new Set();
  for (const round of hand.rounds) {
    for (const { player_id, action } of round.actions) {
      assert.ok(
        !folded.has(player_id) || ACTIONS_AFTER_FOLDING.has(action),
        `${player_id} acts after folding: ${action}`,
      );
      if (action === "Fold") folded.add(player_id);
    }
  }
  return folded;
}

/** @param {{ rounds: { cards?: string[], actions: { player_id: string, action: string, cards?: string[] }[] }[] }} hand */
function cardsOf(hand) {
  const board = hand.rounds.flatMap((round) => round.cards ?? []);
  const dealt = new Map();
  for (const round of hand.rounds) {
    for (const { player_id, action, cards } of round.actions) {
      if (action === "Dealt Cards") dealt.set(player_id, cards);
    }
  }
  const allCards = [...board, ...[...dealt.values()].flat()].filter(
    (card) => card !== "??",
  );
  assert.equal(new Set(allCards).size, allCards.length, "a card dealt twice");
  return { board, dealt };
}

/**
 * The pots the engine would make from what each player put in.
 * @param {ReturnType<typeof readRecordedHandsSync>[number]} parsed
 * @param {Set<string>} folded
 */
function enginePots(parsed, folded) {
  const seats = Array.from({ length: parsed.table_size }, () => ({
    empty: true,
  }));
  for (const player of parsed.players) {
    seats[player.seat] = {
      empty: false,
      id: player.id,
      totalInvested: parsed.contributions.get(player.id) ?? 0,
      betting: folded.has(player.id) ? "folded" : "active",
    };
  }
  return calculatePots(seats).map((pot) => ({
    ...pot,
    eligible: pot.eligibleSeats.map((seat) => seats[seat].id),
  }));
}

/**
 * @param {string[]} eligible
 * @param {ReturnType<typeof cardsOf>} cards
 */
function bestHands(eligible, { board, dealt }) {
  const hands = eligible.map((id) => {
    const holeCards = dealt.get(id);
    assert.ok(
      holeCards?.every((card) => card !== "??"),
      `${id} reaches showdown without known cards`,
    );
    return { id, ...HandRankings.bestCombination([...holeCards, ...board]) };
  });
  hands.sort((a, b) => HandRankings.compare(a.hand, b.hand));
  const [best] = hands;
  return hands.filter(
    (other) => HandRankings.compare(other.hand, best.hand) === 0,
  );
}

/**
 * @param {object} recorded
 * @param {{ eligible: string[], isUncalled?: boolean }} pot
 * @param {ReturnType<typeof cardsOf>} cards
 */
function assertPotWinners(recorded, pot, cards) {
  const winnerIds = recorded.player_wins.map((win) => win.player_id);
  if (pot.isUncalled) {
    assert.equal(recorded.winning_hand, null, "an uncalled bet names no hand");
    assert.deepEqual(winnerIds, pot.eligible);
    return;
  }
  const winners = bestHands(pot.eligible, cards);
  assert.deepEqual(
    winnerIds.toSorted(),
    winners.map(({ id }) => id).toSorted(),
    "the best hand wins the pot",
  );
  const [winner] = winners;
  assert.equal(recorded.winning_hand, HandRankings.formatHand(winner.hand));
  if (recorded.winning_cards && winners.length === 1) {
    assert.deepEqual(
      recorded.winning_cards.toSorted(),
      winner.cards.toSorted(),
    );
  }
}

/**
 * Saves the hand and reads it back as the server does, returning it as the
 * parser checked it.
 * @param {object} hand
 */
async function recordAndRead(hand) {
  process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "history-fixture-"));
  const gameId = hand.game_number.replace(/-\d+$/, "");
  writeHandToFile(gameId, hand);
  assert.deepEqual(
    await readHandsFromFile(gameId),
    [hand],
    "the hand reads back as recorded",
  );
  const [parsed] = readRecordedHandsSync(gameId);
  return parsed;
}

/** @param {object} hand */
async function assertPlayable(hand) {
  const parsed = await recordAndRead(hand);
  const folded = foldedPlayers(hand);
  const cards = cardsOf(hand);
  const inHand = parsed.players.filter(
    ({ id }) => parsed.contributions.has(id) && !folded.has(id),
  );
  if (inHand.length === 1) {
    assert.equal(parsed.pots.length, 1, "a hand won by folds has one pot");
    assert.equal(parsed.pots[0].player_wins[0].player_id, inHand[0].id);
    assert.equal(parsed.pots[0].winning_hand, null);
  } else {
    const pots = enginePots(parsed, folded);
    assert.deepEqual(
      parsed.pots.map((pot) => pot.amount),
      pots.map((pot) => pot.amount),
      "the pots follow from what each player put in",
    );
    for (const [index, pot] of pots.entries()) {
      assertPotWinners(parsed.pots[index], pot, cards);
    }
  }
  for (const player of hand.players) {
    const filtered = filterHandForPlayer(hand, player.id);
    getHandReplay(filtered, player.id, getHandView(filtered, player.id));
  }
}

describe("hand history fixtures", () => {
  for (const [name, hand] of Object.entries({
    ...HISTORY_HANDS,
    ...CATALOG_HISTORY_HANDS,
  })) {
    it(`${name} is a hand the game could have played`, async () => {
      await assertPlayable(hand);
    });
  }
});
