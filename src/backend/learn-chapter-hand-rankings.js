import {
  CHARON_SEAT,
  LEARNER_SEAT,
  dealHeadsUp,
} from "./learn-chapter-table.js";

/**
 * Before the flop, Charon, on the button, calls the big blind.
 * @type {import('./learn-chapter.js').HandScript["entries"]}
 */
const CHARON_CALLS = [{ kind: "bot", seat: CHARON_SEAT, action: "call" }];

/**
 * Three hands that meet at showdown, one idea each: a higher kind of hand
 * wins, a kicker breaks a tie between the same kind, and equal hands split
 * the pot. Only the first is played street by street; the others skip to
 * the showdown, which is all they are about.
 * @type {import('./learn-chapter.js').ChapterScript}
 */
export const HAND_RANKINGS = {
  slug: "hand-rankings",
  hands: [
    {
      ...dealHeadsUp(["Ah", "4h"], ["Js", "9c"]),
      board: ["Kh", "7h", "8c", "2h", "Td"],
      entries: [
        {
          kind: "say",
          line: "Welcome back! Every poker hand is one of ten kinds, from a **royal flush** down to a **high card**. When hands meet at showdown, the higher kind wins. Let's play a few.",
        },
        ...CHARON_CALLS,
        {
          kind: "act",
          line: "Just the two of us this time. I called your big blind: check to see the flop.",
          focus: { target: "action", action: "check" },
          expect: "check",
          wrong: {
            fold: "Folding throws your cards away when staying in costs nothing. Tap Check.",
            raise: "Raising comes in a later chapter. For now, tap Check.",
            allIn: "All-in comes in a later chapter. For now, tap Check.",
          },
        },
        {
          kind: "rankings",
          line: "That box under the board names your best hand so far: **ace high**, as nothing pairs your cards. It's a button too: **tap it** now to see all ten kinds of hand, best at the top.",
          focus: { target: "handRank" },
        },
        {
          kind: "say",
          line: "Ace high is the weakest kind of hand. But look: four hearts already, two in your hand and two on the board. One more makes a flush.",
        },
        { kind: "skip", to: "river" },
        {
          kind: "bestHand",
          line: "Let's skip to the river. The 2 of hearts gives you a **flush**: five cards of one suit. Pick the five cards that make it.",
          wrong:
            "A flush is five cards of one suit. Pick your five hearts: two in your hand, three on the board.",
        },
        { kind: "skip", to: "showdown" },
        {
          kind: "winner",
          line: "Cards up! I have a **straight**: five cards in a row, 7 to jack. Who wins? Tap their name, or Split pot if it's a tie.",
          wrong:
            "A straight is strong, but a flush ranks one place higher, so one of us wins outright. Who is it?",
        },
        {
          kind: "say",
          line: "Right: a flush ranks above a straight, so the pot is yours.",
          focus: { target: "seat", seat: LEARNER_SEAT },
        },
      ],
    },
    {
      ...dealHeadsUp(["Ks", "Qd"], ["Kd", "9c"]),
      board: ["Kc", "7d", "4s", "2h", "8c"],
      entries: [
        {
          kind: "say",
          line: "New hand! This time we'll skip straight to the showdown.",
        },
        { kind: "skip", to: "showdown" },
        {
          kind: "winner",
          line: "We both have a **pair** of kings. Who wins this time?",
          wrong:
            "Same pair, so the next highest card decides: your queen against my 9.",
        },
        {
          kind: "say",
          line: "Yes! With the same kind of hand, the next highest card decides. Your queen beats my 9: it's your **kicker**.",
          focus: { target: "seat", seat: LEARNER_SEAT },
        },
        {
          kind: "say",
          line: "Only five cards count: your pair and your three highest other cards.",
          focus: { target: "pot" },
        },
      ],
    },
    {
      ...dealHeadsUp(["Qc", "2d"], ["Jd", "3c"]),
      board: ["5s", "6d", "7c", "8h", "9s"],
      entries: [
        {
          kind: "say",
          line: "Last hand. Let's skip to the showdown again.",
        },
        { kind: "skip", to: "showdown" },
        {
          kind: "winner",
          line: "We both have a straight, 5 to 9. Who wins this one?",
          wrong:
            "Look closer: the board itself is the straight, and neither of us has a card that beats it.",
        },
        {
          kind: "say",
          line: "The board itself is a straight, 5 to 9, and neither of us has a card that beats it. Equal hands **split** the pot: we each get half.",
          focus: { target: "board" },
        },
        {
          kind: "say",
          line: "Suits never break a tie. That's hand rankings! Next up: the blinds, positions and every action you can take.",
        },
      ],
    },
  ],
};
