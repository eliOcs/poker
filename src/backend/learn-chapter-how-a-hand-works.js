import { BOTS } from "./bot-roster.js";
import { CHARON } from "./learn-coach.js";
import { LEARNER } from "./learn-chapter.js";
import { bigBlinds } from "../shared/big-blinds.js";

/** @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex */

/** @param {number} index */
const bot = (index) =>
  /** @type {(typeof BOTS)[number]} */ (BOTS[index]).player;
const LEARNER_SEAT = /** @type {SeatIndex} */ (0);
// Opposite the learner, at the top of the table, under the coach's bubble.
const CHARON_SEAT = /** @type {SeatIndex} */ (3);
/** @param {number} seat */
const fold = (seat) => ({
  kind: /** @type {const} */ ("bot"),
  seat: /** @type {SeatIndex} */ (seat),
  action: /** @type {const} */ ("fold"),
});

/**
 * One hand at a full six-player table, where everyone but Charon folds and
 * the two of them check it down to a river bet: every street and a
 * showdown, with as few betting decisions as a whole hand allows. The
 * learner is the big blind, so they owe nothing preflop and act first after.
 * @type {import('./learn-chapter.js').ChapterScript}
 */
export const HOW_A_HAND_WORKS = {
  slug: "how-a-hand-works",
  hands: [
    {
      blinds: { ante: 0, small: 50, big: 100 },
      button: /** @type {SeatIndex} */ (4),
      seats: [
        { player: LEARNER, stack: 10000, cards: ["9h", "8h"] },
        { player: bot(0), stack: 10000, cards: ["4c", "2d"] },
        { player: bot(1), stack: 10000, cards: ["9c", "3s"] },
        { player: CHARON.player, stack: 10000, cards: ["Kc", "Js"] },
        { player: bot(2), stack: 10000, cards: ["Qd", "5c"] },
        { player: bot(3), stack: 10000, cards: ["8s", "3h"] },
      ],
      board: ["7h", "2c", "Kh", "6s", "Td"],
      entries: [
        {
          kind: "say",
          line: "Welcome to the table! I'm Charon, and I'll teach you as we play. In Texas Hold'em you win chips in two ways: have the best hand at the end, or get everyone else to **fold**, which means give up.",
        },
        {
          kind: "say",
          line: "You've been dealt two cards face down: your **hole cards**. Only you can see them. Everyone else has two of their own.",
          focus: { target: "ownCards" },
        },
        {
          kind: "say",
          line: "Dot and you have already put chips in: the **blinds**, forced bets that give everyone something to play for. A later chapter covers them.",
          focus: { target: "bets" },
        },
        {
          kind: "say",
          line: "Now each player takes a turn, going **clockwise** around the table: fold, or put in chips to stay in. Watch what the others do.",
        },
        fold(1),
        fold(2),
        { kind: "bot", seat: CHARON_SEAT, action: "call" },
        fold(4),
        fold(5),
        {
          kind: "act",
          line: "Everyone folded except me: I **called**, putting in as much as your blind to stay in. You owe nothing more, so you can **check**: stay in without adding chips. Tap Check.",
          focus: { target: "action", action: "check" },
          expect: "check",
          wrong: {
            fold: "Folding throws your cards away when staying in costs nothing. Tap Check.",
            raise:
              "Raising puts in more chips. That comes in a later chapter. For now, tap Check.",
            allIn:
              "All-in bets every chip you have! That comes in a later chapter. For now, tap Check.",
          },
        },
        {
          kind: "say",
          line: "Three cards land face up in the middle: the **flop**. They are **community cards**, shared by everyone. Each player combines them with their own hole cards.",
          focus: { target: "board" },
        },
        {
          kind: "act",
          line: "Each new card starts a new round of betting, and this time you act first. Check again.",
          focus: { target: "action", action: "check" },
          expect: "check",
          wrong: {
            fold: "Folding throws your cards away when staying in costs nothing. Tap Check.",
            bet: "Betting comes in a later chapter. For now, tap Check.",
            allIn: "All-in comes in a later chapter. For now, tap Check.",
          },
        },
        { kind: "bot", seat: CHARON_SEAT, action: "check" },
        {
          kind: "say",
          line: "The fourth card is the **turn**. Your 9 and 8, with the 7 and 6 on the board, make four cards in a row. One more in the right place makes a **straight**.",
          focus: { target: "board" },
        },
        {
          kind: "act",
          line: "Check once more.",
          focus: { target: "action", action: "check" },
          expect: "check",
        },
        { kind: "bot", seat: CHARON_SEAT, action: "check" },
        {
          kind: "say",
          line: "The fifth and last card is the **river**. The 10 completes your straight: 6, 7, 8, 9, 10.",
          focus: { target: "board" },
        },
        {
          kind: "act",
          line: "This is the last round of betting. Check, and see what I do.",
          focus: { target: "action", action: "check" },
          expect: "check",
        },
        { kind: "bot", seat: CHARON_SEAT, action: "bet", amount: bigBlinds(3) },
        {
          kind: "act",
          line: "I **bet** 3 BB. To stay in the hand you have to call it, putting in as much as I did. Your straight is strong, so call.",
          focus: { target: "action", action: "call" },
          expect: "call",
          wrong: {
            fold: "Folding hands me the pot without a fight, and your straight is strong. Tap Call.",
            raise:
              "Raising can win more with a hand this strong, but that comes in a later chapter. Tap Call.",
            allIn:
              "All-in risks every chip you have. That comes in a later chapter. Tap Call.",
          },
        },
        {
          kind: "say",
          line: "**Showdown**: the cards are turned face up. Each player makes the best five-card hand out of seven cards: their two hole cards and the five on the board. Your straight beats my pair of kings.",
          focus: { target: "seat", seat: LEARNER_SEAT },
        },
        {
          kind: "say",
          line: "The pot is yours! That's a whole hand: hole cards, flop, turn, river and showdown. Next, find out which hands beat which in Hand rankings.",
          focus: { target: "pot" },
        },
      ],
    },
  ],
};
