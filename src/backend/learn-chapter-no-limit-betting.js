import {
  CHARON_SEAT,
  LEARNER_SEAT,
  dealAtBasicsTable,
  fold,
} from "./learn-chapter-table.js";
import { bigBlinds } from "../shared/big-blinds.js";

/** @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex */

const ADA_SEAT = /** @type {SeatIndex} */ (1);

/**
 * Hands at the basics table on what no-limit allows: the smallest bet and
 * raise, which the learner makes against Charon's bet, then every chip, as
 * the learner goes all-in with a short stack, and last the side pot that
 * opens when another player is all-in.
 * @type {import('./learn-chapter.js').ChapterScript}
 */
export const NO_LIMIT_BETTING = {
  slug: "no-limit-betting",
  hands: [
    {
      ...dealAtBasicsTable([
        ["8h", "7h"],
        ["Qs", "4d"],
        ["Th", "3c"],
        ["Kc", "Qd"],
        ["9s", "5d"],
        ["6c", "2h"],
      ]),
      board: ["8c", "7d", "2s", "Jh", "4c"],
      entries: [
        {
          kind: "say",
          line: "In **no-limit** Hold'em you may bet any amount, from the smallest the rules allow up to every chip in front of you. This chapter is about those limits.",
        },
        fold(1),
        fold(2),
        { kind: "bot", seat: CHARON_SEAT, action: "call" },
        fold(4),
        fold(5),
        {
          kind: "act",
          line: "I called 1 BB, and Dot folded the small blind. Nobody raised your big blind, so **check** to see the flop for free.",
          focus: { target: "action", action: "check" },
          expect: "check",
          wrong: {
            raise:
              "Raising is allowed, but let's see the flop cheaply this time. Check.",
            allIn:
              "All-in risks every chip you have to win 1.5 BB. Check, it's free.",
          },
        },
        {
          kind: "act",
          line: "The 8 and the 7 give you **two pair**. The smallest bet you could make is 1 BB, the big blind, but **check**: I'm likely to bet, and then you can raise me.",
          focus: { target: "action", action: "check" },
          expect: "check",
          wrong: {
            bet: "Betting works too, but this time check and let me bet first.",
            allIn:
              "All-in is allowed, but it risks 100 BB to win a small pot. Check, and let me bet first.",
          },
        },
        { kind: "bot", seat: CHARON_SEAT, action: "bet", amount: bigBlinds(3) },
        {
          kind: "minRaise",
          line: "I bet 3 BB. A **raise** must add at least as much as the bet it raises. What's the smallest raise you can make?",
          choices: [bigBlinds(4), bigBlinds(6), bigBlinds(9)],
          wrong:
            "A raise adds at least my whole bet on top of it: 3 BB, and 3 more.",
        },
        {
          kind: "act",
          line: "Right, 6 BB: my 3 BB, and 3 more. Two pair is worth a raise, so make the smallest one: tap Min, then Raise.",
          focus: { target: "action", action: "raise" },
          expect: "raise",
          amount: bigBlinds(6),
          wrong: {
            call: "Calling is fine, but two pair wants more chips in. Raise to 6 BB.",
            fold: "Folding two pair gives up a strong hand. Raise to 6 BB.",
            allIn:
              "All-in is allowed in no-limit, but it risks 100 BB to win a small pot. Raise to 6 BB.",
          },
        },
        { kind: "bot", seat: CHARON_SEAT, action: "fold" },
        {
          kind: "say",
          line: "I fold, so the pot is yours. Had I raised you back, I'd have had to make it at least 9 BB: your raise added 3 BB, so mine must add 3 more.",
          focus: { target: "pot" },
        },
      ],
    },
    {
      ...dealAtBasicsTable(
        [
          ["Ah", "Qc"],
          ["Js", "6h"],
          ["5c", "4h"],
          ["9s", "9d"],
          ["Kd", "3s"],
          ["Tc", "8d"],
        ],
        LEARNER_SEAT,
        { [LEARNER_SEAT]: bigBlinds(15) },
      ),
      board: ["Ad", "7c", "4s", "Kh", "2d"],
      entries: [
        {
          kind: "say",
          line: "A few hands later, you've lost some chips: 15 BB left. With a stack this short, the raise that works best is often all of it: **all-in**.",
          focus: { target: "seat", seat: LEARNER_SEAT },
        },
        {
          kind: "bot",
          seat: CHARON_SEAT,
          action: "raise",
          amount: bigBlinds(2.5),
        },
        fold(4),
        fold(5),
        {
          kind: "act",
          line: "I raised to 2.5 BB. Ace-queen is strong, and any raise would commit most of your chips anyway, so put them all in: tap Max, then **All-In**.",
          focus: { target: "action", action: "allIn" },
          expect: "allIn",
          wrong: {
            fold: "Ace-queen is too strong to fold with 15 BB. Go all-in: tap Max, then All-In.",
            call: "Calling leaves you too few chips to play after the flop. Go all-in: tap Max, then All-In.",
            raise:
              "A raise that leaves a few chips behind commits you anyway. Go all-in: tap Max, then All-In.",
          },
        },
        fold(1),
        fold(2),
        { kind: "bot", seat: CHARON_SEAT, action: "call" },
        {
          kind: "say",
          line: "I called, so the cards were dealt to the river: once you're all-in, there's nothing left to decide. Your pair of aces beats my 9s, and you double up.",
          focus: { target: "pot" },
        },
        {
          kind: "say",
          line: "I had more chips than you, but all-in you can't be bet out of a hand, and each player can win from another only as much as they put in themselves.",
        },
      ],
    },
    {
      ...dealAtBasicsTable(
        [
          ["Kh", "Jh"],
          ["As", "Ad"],
          ["7d", "2c"],
          ["Qc", "Qd"],
          ["9h", "4d"],
          ["Ts", "5s"],
        ],
        undefined,
        { [ADA_SEAT]: bigBlinds(8) },
      ),
      board: ["Kd", "8h", "3c", "6s", "2h"],
      entries: [
        {
          kind: "say",
          line: "Last hand. Ada is short this time, with 8 BB, and you're the big blind.",
          focus: { target: "seat", seat: ADA_SEAT },
        },
        { kind: "bot", seat: ADA_SEAT, action: "allIn" },
        fold(2),
        { kind: "bot", seat: CHARON_SEAT, action: "call" },
        fold(4),
        fold(5),
        {
          kind: "act",
          line: "Ada went all-in for 8 BB, and I called. With 1 BB in already, king-jack suited is worth the 7 BB more: **call**.",
          focus: { target: "action", action: "call" },
          expect: "call",
          wrong: {
            fold: "With 1 BB in already and a big pot, king-jack suited is worth a call. Call.",
            raise:
              "Raising is allowed, but this hand is about calling. Call the 7 BB.",
            allIn: "All-in risks every chip you have. Call the 7 BB this time.",
          },
        },
        {
          kind: "act",
          line: "A king on the flop gives you a pair. Ada has no chips left to bet, so only you and I can still act. **Check** to me.",
          focus: { target: "action", action: "check" },
          expect: "check",
          wrong: {
            bet: "Betting works too, but check this time and see what I do.",
            allIn:
              "All-in is allowed, but it risks 90 BB more. Check, and see what I do.",
          },
        },
        {
          kind: "bot",
          seat: CHARON_SEAT,
          action: "bet",
          amount: bigBlinds(10),
        },
        {
          kind: "act",
          line: "I bet 10 BB, which Ada has no chips left to match. Your kings are worth a **call**.",
          focus: { target: "action", action: "call" },
          expect: "call",
          wrong: {
            fold: "Your pair of kings is worth a call. Call the 10 BB.",
            raise: "Raising works too, but call the 10 BB this time.",
            allIn: "All-in risks every chip you have. Call the 10 BB.",
          },
        },
        {
          kind: "say",
          line: "Now there are two pots. The **main pot**, 24.5 BB, holds what all three of us put in: 8 BB each, and Dot's small blind. The **side pot**, 20 BB, holds my bet and your call, which Ada had no chips to match, so only you and I can win it.",
          focus: { target: "pot" },
        },
        { kind: "skip", to: "showdown" },
        {
          kind: "winner",
          line: "We checked to the end, and the cards turn over. Who wins the main pot, 24.5 BB?",
          wrong:
            "All three of us play for the main pot, so the best of the three hands wins it.",
        },
        {
          kind: "say",
          line: "Right! Ada's aces are the best of the three hands, so Ada wins the main pot.",
          pot: 0,
        },
        {
          kind: "winner",
          line: "That leaves the side pot, 20 BB. Who wins it?",
          pot: 1,
          wrong:
            "Ada put in only 8 BB, so Ada can't win the side pot. Compare only your hand and mine.",
        },
        {
          kind: "say",
          line: "Right! Your kings beat my queens, so the side pot is yours, even though Ada had the best hand. An all-in player wins at most what they matched from each other player.",
          pot: 1,
        },
      ],
    },
  ],
};
