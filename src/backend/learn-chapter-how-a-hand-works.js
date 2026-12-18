import { BOTS } from "./bot-roster.js";
import { LEARNER } from "./learn-chapter.js";
import { bigBlinds } from "../shared/big-blinds.js";

/** @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex */

const ADA = /** @type {(typeof BOTS)[number]} */ (BOTS[0]).player;
const LEARNER_SEAT = /** @type {SeatIndex} */ (0);
const ADA_SEAT = /** @type {SeatIndex} */ (1);

/**
 * One heads-up hand, checked down to a river bet: every street and a
 * showdown, with as few betting decisions as a whole hand allows.
 * @type {import('./learn-chapter.js').ChapterScript}
 */
export const HOW_A_HAND_WORKS = {
  slug: "how-a-hand-works",
  blinds: { ante: 0, small: 50, big: 100 },
  button: ADA_SEAT,
  seats: [
    { player: LEARNER, stack: 10000, cards: ["9h", "8h"] },
    { player: ADA, stack: 10000, cards: ["Kc", "Js"] },
  ],
  board: ["7h", "2c", "Kh", "6s", "Td"],
  entries: [
    {
      kind: "say",
      line: "Welcome to the table! I'm Charon. In Texas Hold'em you win chips in two ways: have the best hand at the end, or get everyone else to **fold**, which means give up.",
    },
    {
      kind: "say",
      line: "You've been dealt two cards face down: your **hole cards**. Only you can see them. Ada has two of her own.",
      focus: { target: "ownCards" },
    },
    {
      kind: "say",
      line: "You and Ada have already put chips in: the **blinds**, forced bets that give everyone something to play for. A later chapter covers them.",
    },
    { kind: "bot", seat: ADA_SEAT, action: "call" },
    {
      kind: "act",
      line: "Ada called, matching your blind. Nobody owes anything, so you can **check**: stay in without adding chips. Tap Check.",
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
    { kind: "bot", seat: ADA_SEAT, action: "check" },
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
    { kind: "bot", seat: ADA_SEAT, action: "check" },
    {
      kind: "say",
      line: "The fifth and last card is the **river**. The 10 completes your straight: 6, 7, 8, 9, 10.",
      focus: { target: "board" },
    },
    {
      kind: "act",
      line: "This is the last round of betting. Check, and see what Ada does.",
      focus: { target: "action", action: "check" },
      expect: "check",
    },
    { kind: "bot", seat: ADA_SEAT, action: "bet", amount: bigBlinds(3) },
    {
      kind: "act",
      line: "Ada **bets** 3 BB. To stay in the hand you have to **call**: put in as much as she did. Your straight is strong, so call.",
      focus: { target: "action", action: "call" },
      expect: "call",
      wrong: {
        fold: "Folding hands Ada the pot without a fight, and your straight is strong. Tap Call.",
        raise:
          "Raising can win more with a hand this strong, but that comes in a later chapter. Tap Call.",
        allIn:
          "All-in risks every chip you have. That comes in a later chapter. Tap Call.",
      },
    },
    {
      kind: "say",
      line: "**Showdown**: the cards are turned face up. Each player makes the best five-card hand out of seven cards: their two hole cards and the five on the board. Your straight beats Ada's pair of kings.",
      focus: { target: "seat", seat: LEARNER_SEAT },
    },
    {
      kind: "say",
      line: "The pot is yours! That's a whole hand: hole cards, flop, turn, river and showdown. Next, find out which hands beat which in Hand rankings.",
      focus: { target: "pot" },
    },
  ],
};
