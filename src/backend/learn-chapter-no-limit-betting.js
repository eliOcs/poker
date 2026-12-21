import {
  CHARON_SEAT,
  LEARNER_SEAT,
  dealAtBasicsTable,
  fold,
} from "./learn-chapter-table.js";
import { bigBlinds } from "../shared/big-blinds.js";

/**
 * Hands at the basics table on what no-limit allows: the smallest bet and
 * raise, which the learner makes against Charon's bet, then every chip, as
 * the learner goes all-in with a short stack.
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
  ],
};
