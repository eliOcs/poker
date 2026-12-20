import {
  CHARON_SEAT,
  LEARNER_SEAT,
  dealAtBasicsTable,
  fold,
} from "./learn-chapter-table.js";
import { bigBlinds } from "../shared/big-blinds.js";

/** @typedef {import('./poker/seat-index.js').SeatIndex} SeatIndex */

const BIT_SEAT = /** @type {SeatIndex} */ (2);

/**
 * Hands at the basics table as the button goes round, the bots playing
 * along: the learner acts first and folds, then plays from the big blind,
 * where they act first after the flop, and last from the button.
 * @type {import('./learn-chapter.js').ChapterScript}
 */
export const BETTING_BASICS = {
  slug: "betting-basics",
  hands: [
    {
      ...dealAtBasicsTable(
        [
          ["7c", "2d"],
          ["8s", "4d"],
          ["Ah", "Jd"],
          ["Qs", "Qh"],
          ["9d", "5c"],
          ["Ts", "3h"],
        ],
        CHARON_SEAT,
      ),
      board: ["Kc", "8h", "3d", "6s", "Jc"],
      entries: [
        {
          kind: "say",
          line: "This chapter is about the seats. The **dealer button**, the D by my seat, marks who deals this hand. It moves one seat clockwise after every hand.",
          focus: { target: "seat", seat: CHARON_SEAT },
        },
        {
          kind: "say",
          line: "The two players to the button's left put chips in before the cards are dealt: Chip the **small blind**, half a big blind, and Dot the **big blind**, 1 BB.",
          focus: { target: "bets" },
        },
        {
          kind: "act",
          line: "Before the flop, the player to the big blind's left acts first: you. A 7 and a 2 of different suits is the weakest start in poker, so **fold**. It costs nothing, as you have no chips in yet.",
          focus: { target: "action", action: "fold" },
          expect: "fold",
          wrong: {
            call: "Calling costs 1 BB with the weakest hand there is. Fold it.",
            raise:
              "Raising with the weakest hand there is throws chips away. Fold it.",
            allIn:
              "All-in risks every chip you have on the weakest hand there is. Fold it.",
          },
        },
        fold(1),
        { kind: "bot", seat: BIT_SEAT, action: "raise", amount: bigBlinds(3) },
        { kind: "bot", seat: CHARON_SEAT, action: "call" },
        fold(4),
        fold(5),
        {
          kind: "say",
          line: "Out of the hand, you can still watch the turns go clockwise: Ada folded, Bit **raised** to 3 BB, more than the big blind, I called, and the blinds folded.",
        },
      ],
    },
    {
      ...dealAtBasicsTable([
        ["Th", "9h"],
        ["6c", "2s"],
        ["Jc", "4d"],
        ["Kd", "Qc"],
        ["8d", "3s"],
        ["7s", "5c"],
      ]),
      board: ["Kh", "9c", "4h", "2h", "7d"],
      entries: [
        {
          kind: "say",
          line: "Next hand. The button moved one seat clockwise to Chip, and the blinds moved with it: Dot is the small blind, and you're the big blind.",
          focus: { target: "bets" },
        },
        {
          kind: "nextToAct",
          line: "Before the flop, the player to the big blind's left acts first. Who is it this time?",
          wrong:
            "You're the big blind now, so count one seat clockwise from you.",
        },
        fold(1),
        fold(2),
        {
          kind: "bot",
          seat: CHARON_SEAT,
          action: "raise",
          amount: bigBlinds(3),
        },
        fold(4),
        fold(5),
        {
          kind: "act",
          line: "Right, Ada. Then I raised to 3 BB, and everyone else folded. To stay in, you must put in 2 BB more. Your 10 and 9 of hearts are worth it: **call**.",
          focus: { target: "action", action: "call" },
          expect: "call",
          wrong: {
            fold: "Your 10 and 9 of hearts are worth 2 BB more. Tap Call.",
            raise: "Raising is possible too, but this time call.",
            allIn:
              "All-in risks every chip you have. That comes in the next chapter. Tap Call.",
          },
        },
        {
          kind: "act",
          line: "After the flop, the first player still in to the button's left acts first. Chip has the button and Dot folded, so that's you. **Check**.",
          focus: { target: "action", action: "check" },
          expect: "check",
          wrong: {
            fold: "Folding throws your cards away when staying in costs nothing. Tap Check.",
            bet: "Betting comes in the next hand. For now, tap Check.",
            allIn: "All-in comes in the next chapter. For now, tap Check.",
          },
        },
        { kind: "bot", seat: CHARON_SEAT, action: "bet", amount: bigBlinds(3) },
        {
          kind: "act",
          line: "I bet 3 BB. I act after you every round now, so I see what you do before I decide: that's **position**. You have a pair of 9s and four hearts: call.",
          focus: { target: "action", action: "call" },
          expect: "call",
          wrong: {
            fold: "A pair and four hearts are worth 3 BB. Tap Call.",
            raise: "Raising is possible too, but this time call.",
            allIn:
              "All-in risks every chip you have. That comes in the next chapter. Tap Call.",
          },
        },
        {
          kind: "say",
          line: "The 2 of hearts on the turn makes your flush: five hearts. Let's skip to the showdown.",
          focus: { target: "board" },
        },
        { kind: "skip", to: "showdown" },
        {
          kind: "say",
          line: "Your flush beats my pair of kings. A few hands from now, the button comes round to you.",
          focus: { target: "pot" },
        },
      ],
    },
    {
      ...dealAtBasicsTable(
        [
          ["As", "Kh"],
          ["9c", "3d"],
          ["Qd", "Tc"],
          ["8h", "8c"],
          ["6d", "2c"],
          ["Jh", "4s"],
        ],
        LEARNER_SEAT,
      ),
      board: ["Kd", "7s", "2d", "5h", "Qs"],
      entries: [
        {
          kind: "say",
          line: "Now you have the button: after the flop you act last, every round. That's the best seat at the table. Ada and Bit post the blinds.",
          focus: { target: "seat", seat: LEARNER_SEAT },
        },
        { kind: "bot", seat: CHARON_SEAT, action: "call" },
        fold(4),
        fold(5),
        {
          kind: "act",
          line: "I called 1 BB, and Chip and Dot folded. An ace and a king make a strong start, so **raise**: tap 2.5 BB, then Raise.",
          focus: { target: "action", action: "raise" },
          expect: "raise",
          amount: bigBlinds(2.5),
          wrong: {
            fold: "Folding an ace and a king gives up a strong hand. Raise to 2.5 BB.",
            call: "Calling works, but a hand this strong wants more chips in. Raise to 2.5 BB.",
            allIn:
              "All-in risks every chip you have. That comes in the next chapter. Raise to 2.5 BB.",
          },
        },
        fold(1),
        { kind: "bot", seat: BIT_SEAT, action: "call" },
        { kind: "bot", seat: CHARON_SEAT, action: "call" },
        {
          kind: "nextToAct",
          line: "Ada folded, and Bit and I called. Three of us see the flop: who acts first now?",
          wrong:
            "After the flop, count clockwise from the button, your seat. Ada folded, so it's the next player still in.",
        },
        { kind: "bot", seat: BIT_SEAT, action: "check" },
        { kind: "bot", seat: CHARON_SEAT, action: "check" },
        {
          kind: "act",
          line: "Right, Bit. We both checked, and you saw that before deciding: that's position. Your king makes a pair with the best kicker, so **bet** half the pot: tap 1/2, then Bet.",
          focus: { target: "action", action: "bet" },
          expect: "bet",
          amount: bigBlinds(4),
          wrong: {
            check:
              "Checking is allowed, but a pair of kings is worth a bet. Tap 1/2, then Bet.",
            fold: "Never fold when checking is free! Tap 1/2, then Bet.",
            allIn:
              "All-in risks every chip you have. That comes in the next chapter. Tap 1/2, then Bet.",
          },
        },
        fold(2),
        fold(CHARON_SEAT),
        {
          kind: "say",
          line: "We both folded, so the pot is yours, and nobody saw your cards. That's every action: fold, check, call, bet and raise. Next: how much you can bet, in No-limit betting.",
          focus: { target: "pot" },
        },
      ],
    },
  ],
};
