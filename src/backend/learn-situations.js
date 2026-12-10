import { bigBlinds } from "../shared/big-blinds.js";
import { BIG_BLIND_SITUATIONS } from "./learn-big-blind.js";

/** @type {import('./learn-types.js').Position[]} */
export const LEARN_POSITIONS = ["LJ", "HJ", "CO", "BTN", "SB", "BB"];

// Bet amounts here are street totals in BB. Convert to cents at the view boundary.
/** @satisfies {Partial<Record<import("./learn-types.js").RangeKey, import("./learn-types.js").SituationDefinition<number>>>} */
const FOLLOWUPS = {
  ...BIG_BLIND_SITUATIONS,
  SB_VS_LJ_OPEN: {
    position: "SB",
    opponent: "LJ",
    opponentAction: "Open",
    opponentRangeKey: "LJ",
    title: "SB vs LJ Open",
    history: "LJ raised to 2.5 BB; HJ, CO and BTN folded. BB is still to act.",
    heroBet: 0.5,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "Out of position vs LJ",
  },
  SB_VS_LJ_4BET: {
    position: "SB",
    opponent: "LJ",
    opponentAction: "4-bet",
    opponentRangeKey: "LJ_RAISE_SB",
    previousRangeKey: "SB_VS_LJ_OPEN",
    title: "SB 3-bet vs LJ 4-bet",
    history:
      "LJ raised to 2.5 BB; HJ, CO and BTN folded. You 3-bet to 10 BB and BB folded. LJ 4-bet to 23 BB.",
    heroBet: 10,
    currentBet: 23,
    minRaiseTo: 36,
    lastAction: "raise",
    explanationTitle: "Out of position vs LJ",
  },
  SB_VS_HJ_OPEN: {
    position: "SB",
    opponent: "HJ",
    opponentAction: "Open",
    opponentRangeKey: "HJ",
    title: "SB vs HJ Open",
    history:
      "LJ folded, HJ raised to 2.5 BB; CO and BTN folded. BB is still to act.",
    heroBet: 0.5,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "Out of position vs HJ",
  },
  SB_VS_HJ_4BET: {
    position: "SB",
    opponent: "HJ",
    opponentAction: "4-bet",
    opponentRangeKey: "HJ_RAISE_SB",
    previousRangeKey: "SB_VS_HJ_OPEN",
    title: "SB 3-bet vs HJ 4-bet",
    history:
      "LJ folded, HJ raised to 2.5 BB; CO and BTN folded. You 3-bet to 10 BB and BB folded. HJ 4-bet to 23 BB.",
    heroBet: 10,
    currentBet: 23,
    minRaiseTo: 36,
    lastAction: "raise",
    explanationTitle: "Out of position vs HJ",
  },
  SB_VS_CO_OPEN: {
    position: "SB",
    opponent: "CO",
    opponentAction: "Open",
    opponentRangeKey: "CO",
    title: "SB vs CO Open",
    history:
      "LJ and HJ folded, CO raised to 2.5 BB and BTN folded. BB is still to act.",
    heroBet: 0.5,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "Out of position vs CO",
  },
  SB_VS_CO_4BET: {
    position: "SB",
    opponent: "CO",
    opponentAction: "4-bet",
    opponentRangeKey: "CO_RAISE_SB",
    previousRangeKey: "SB_VS_CO_OPEN",
    title: "SB 3-bet vs CO 4-bet",
    history:
      "LJ and HJ folded, CO raised to 2.5 BB and BTN folded. You 3-bet to 10 BB and BB folded. CO 4-bet to 23 BB.",
    heroBet: 10,
    currentBet: 23,
    minRaiseTo: 36,
    lastAction: "raise",
    explanationTitle: "Out of position vs CO",
  },
  SB_VS_BTN_OPEN: {
    position: "SB",
    opponent: "BTN",
    opponentAction: "Open",
    opponentRangeKey: "BTN",
    title: "SB vs BTN Open",
    history:
      "LJ, HJ and CO folded, then BTN raised to 2.5 BB. BB is still to act.",
    heroBet: 0.5,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "Out of position vs BTN",
  },
  SB_VS_BTN_4BET: {
    position: "SB",
    opponent: "BTN",
    opponentAction: "4-bet",
    opponentRangeKey: "BTN_RAISE_SB",
    previousRangeKey: "SB_VS_BTN_OPEN",
    title: "SB 3-bet vs BTN 4-bet",
    history:
      "LJ, HJ and CO folded, then BTN raised to 2.5 BB. You 3-bet to 10 BB and BB folded. BTN 4-bet to 23 BB.",
    heroBet: 10,
    currentBet: 23,
    minRaiseTo: 36,
    lastAction: "raise",
    explanationTitle: "Out of position vs BTN",
  },
  BTN_VS_LJ_OPEN: {
    position: "BTN",
    opponent: "LJ",
    opponentAction: "Open",
    opponentRangeKey: "LJ",
    title: "BTN vs LJ Open",
    history:
      "LJ raised to 2.5 BB; HJ and CO folded. Both blinds are still to act.",
    heroBet: 0,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "In position against a tight LJ open",
  },
  BTN_VS_HJ_OPEN: {
    position: "BTN",
    opponent: "HJ",
    opponentAction: "Open",
    opponentRangeKey: "HJ",
    title: "BTN vs HJ Open",
    history:
      "LJ folded, HJ raised to 2.5 BB and CO folded. Both blinds are still to act.",
    heroBet: 0,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "More 3-bets against HJ",
  },
  BTN_VS_CO_OPEN: {
    position: "BTN",
    opponent: "CO",
    opponentAction: "Open",
    opponentRangeKey: "CO",
    title: "BTN vs CO Open",
    history:
      "LJ and HJ folded, then CO raised to 2.5 BB. Both blinds are still to act.",
    heroBet: 0,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "More pressure against CO",
  },
  BTN_VS_LJ_4BET: {
    position: "BTN",
    opponent: "LJ",
    opponentAction: "4-bet",
    opponentRangeKey: "LJ_RAISE_BTN",
    previousRangeKey: "BTN_VS_LJ_OPEN",
    title: "BTN 3-bet vs LJ 4-bet",
    history:
      "LJ opened to 2.5 BB; HJ and CO folded. You 3-bet to 8.5 BB and both blinds folded. LJ 4-bet to 23 BB.",
    heroBet: 8.5,
    currentBet: 23,
    minRaiseTo: 37.5,
    lastAction: "raise",
    explanationTitle: "In position vs LJ",
  },
  BTN_VS_HJ_4BET: {
    position: "BTN",
    opponent: "HJ",
    opponentAction: "4-bet",
    opponentRangeKey: "HJ_RAISE_BTN",
    previousRangeKey: "BTN_VS_HJ_OPEN",
    title: "BTN 3-bet vs HJ 4-bet",
    history:
      "LJ folded, HJ opened to 2.5 BB and CO folded. You 3-bet to 8.5 BB and both blinds folded. HJ 4-bet to 23 BB.",
    heroBet: 8.5,
    currentBet: 23,
    minRaiseTo: 37.5,
    lastAction: "raise",
    explanationTitle: "In position vs HJ",
  },
  BTN_VS_CO_4BET: {
    position: "BTN",
    opponent: "CO",
    opponentAction: "4-bet",
    opponentRangeKey: "CO_RAISE_BTN",
    previousRangeKey: "BTN_VS_CO_OPEN",
    title: "BTN 3-bet vs CO 4-bet",
    history:
      "LJ and HJ folded, then CO opened to 2.5 BB. You 3-bet to 8.5 BB and both blinds folded. CO 4-bet to 23 BB.",
    heroBet: 8.5,
    currentBet: 23,
    minRaiseTo: 37.5,
    lastAction: "raise",
    explanationTitle: "In position vs CO",
  },
  CO_VS_LJ_OPEN: {
    position: "CO",
    opponent: "LJ",
    opponentAction: "Open",
    opponentRangeKey: "LJ",
    title: "CO vs LJ Open",
    history:
      "LJ raised to 2.5 BB and HJ folded. BTN and both blinds are still to act.",
    heroBet: 0,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "Facing a tight LJ range",
  },
  CO_VS_HJ_OPEN: {
    position: "CO",
    opponent: "HJ",
    opponentAction: "Open",
    opponentRangeKey: "HJ",
    title: "CO vs HJ Open",
    history:
      "LJ folded and HJ raised to 2.5 BB. BTN and both blinds are still to act.",
    heroBet: 0,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "Facing a wider HJ range",
  },
  CO_VS_LJ_4BET: {
    position: "CO",
    opponent: "LJ",
    opponentAction: "4-bet",
    opponentRangeKey: "LJ_RAISE_CO",
    previousRangeKey: "CO_VS_LJ_OPEN",
    title: "CO 3-bet vs LJ 4-bet",
    history:
      "LJ opened to 2.5 BB and HJ folded. You 3-bet to 8.5 BB; BTN and both blinds folded. LJ 4-bet to 23 BB.",
    heroBet: 8.5,
    currentBet: 23,
    minRaiseTo: 37.5,
    lastAction: "raise",
    explanationTitle: "In position vs LJ",
  },
  CO_VS_HJ_4BET: {
    position: "CO",
    opponent: "HJ",
    opponentAction: "4-bet",
    opponentRangeKey: "HJ_RAISE_CO",
    previousRangeKey: "CO_VS_HJ_OPEN",
    title: "CO 3-bet vs HJ 4-bet",
    history:
      "LJ folded and HJ opened to 2.5 BB. You 3-bet to 8.5 BB; BTN and both blinds folded. HJ 4-bet to 23 BB.",
    heroBet: 8.5,
    currentBet: 23,
    minRaiseTo: 37.5,
    lastAction: "raise",
    explanationTitle: "In position vs HJ",
  },
  HJ_VS_LJ_OPEN: {
    position: "HJ",
    opponent: "LJ",
    opponentAction: "Open",
    opponentRangeKey: "LJ",
    title: "HJ vs LJ Open",
    history: "LJ raised to 2.5 BB. CO, BTN and both blinds are still to act.",
    heroBet: 0,
    currentBet: 2.5,
    minRaiseTo: 4,
    explanationTitle: "Facing an early-position open",
  },
  HJ_VS_LJ_4BET: {
    position: "HJ",
    opponent: "LJ",
    opponentAction: "4-bet",
    opponentRangeKey: "LJ_RAISE_HJ",
    previousRangeKey: "HJ_VS_LJ_OPEN",
    title: "HJ 3-bet vs LJ 4-bet",
    history:
      "LJ opened to 2.5 BB. You 3-bet to 8.5 BB; CO, BTN and both blinds folded. LJ 4-bet to 23 BB.",
    heroBet: 8.5,
    currentBet: 23,
    minRaiseTo: 37.5,
    lastAction: "raise",
    explanationTitle: "In position vs LJ",
  },
  SB_LIMP_BB: {
    position: "SB",
    opponent: "BB",
    title: "SB Limp vs BB Raise",
    history: "You called to 1 BB. BB raised to 3.5 BB.",
    heroBet: 1,
    currentBet: 3.5,
    minRaiseTo: 6,
    lastAction: "call",
  },
  SB_RAISE_BB: {
    position: "SB",
    opponent: "BB",
    title: "SB Open vs BB 3-bet",
    history: "You raised to 3 BB. BB 3-bet to 9 BB.",
    heroBet: 3,
    currentBet: 9,
    minRaiseTo: 15,
    lastAction: "raise",
  },
  BTN_RAISE_SB: {
    position: "BTN",
    opponent: "SB",
    title: "BTN Open vs SB 3-bet",
    history: "You raised to 2.5 BB. SB 3-bet to 10 BB and BB folded.",
    heroBet: 2.5,
    currentBet: 10,
    minRaiseTo: 17.5,
    lastAction: "raise",
  },
  BTN_RAISE_BB: {
    position: "BTN",
    opponent: "BB",
    title: "BTN Open vs BB 3-bet",
    history: "You raised to 2.5 BB. SB folded and BB 3-bet to 10 BB.",
    heroBet: 2.5,
    currentBet: 10,
    minRaiseTo: 17.5,
    lastAction: "raise",
  },
  CO_RAISE_BTN: {
    position: "CO",
    opponent: "BTN",
    title: "CO Open vs BTN 3-bet",
    history:
      "You raised to 2.5 BB. BTN 3-bet to 8.5 BB and both blinds folded.",
    heroBet: 2.5,
    currentBet: 8.5,
    minRaiseTo: 14.5,
    lastAction: "raise",
    explanationTitle: "Out of position vs BTN",
  },
  CO_RAISE_SB: {
    position: "CO",
    opponent: "SB",
    title: "CO Open vs SB 3-bet",
    history:
      "You raised to 2.5 BB. BTN folded, SB 3-bet to 10 BB and BB folded.",
    heroBet: 2.5,
    currentBet: 10,
    minRaiseTo: 17.5,
    lastAction: "raise",
    explanationTitle: "In position vs SB",
  },
  CO_RAISE_BB: {
    position: "CO",
    opponent: "BB",
    title: "CO Open vs BB 3-bet",
    history: "You raised to 2.5 BB. BTN and SB folded, then BB 3-bet to 10 BB.",
    heroBet: 2.5,
    currentBet: 10,
    minRaiseTo: 17.5,
    lastAction: "raise",
    explanationTitle: "In position vs BB",
  },
  HJ_RAISE_CO: {
    position: "HJ",
    opponent: "CO",
    title: "HJ Open vs CO 3-bet",
    history:
      "You raised to 2.5 BB. CO 3-bet to 8.5 BB; BTN and both blinds folded.",
    heroBet: 2.5,
    currentBet: 8.5,
    minRaiseTo: 14.5,
    lastAction: "raise",
    explanationTitle: "Out of position vs CO",
  },
  HJ_RAISE_BTN: {
    position: "HJ",
    opponent: "BTN",
    title: "HJ Open vs BTN 3-bet",
    history:
      "You raised to 2.5 BB. CO folded, BTN 3-bet to 8.5 BB and both blinds folded.",
    heroBet: 2.5,
    currentBet: 8.5,
    minRaiseTo: 14.5,
    lastAction: "raise",
    explanationTitle: "Out of position vs BTN",
  },
  HJ_RAISE_SB: {
    position: "HJ",
    opponent: "SB",
    title: "HJ Open vs SB 3-bet",
    history:
      "You raised to 2.5 BB. CO and BTN folded, SB 3-bet to 10 BB and BB folded.",
    heroBet: 2.5,
    currentBet: 10,
    minRaiseTo: 17.5,
    lastAction: "raise",
    explanationTitle: "In position vs SB",
  },
  HJ_RAISE_BB: {
    position: "HJ",
    opponent: "BB",
    title: "HJ Open vs BB 3-bet",
    history:
      "You raised to 2.5 BB. CO, BTN and SB folded, then BB 3-bet to 10 BB.",
    heroBet: 2.5,
    currentBet: 10,
    minRaiseTo: 17.5,
    lastAction: "raise",
    explanationTitle: "In position vs BB",
  },
  LJ_RAISE_HJ: {
    position: "LJ",
    opponent: "HJ",
    title: "LJ Open vs HJ 3-bet",
    history:
      "You raised to 2.5 BB. HJ 3-bet to 8.5 BB; CO, BTN and both blinds folded.",
    heroBet: 2.5,
    currentBet: 8.5,
    minRaiseTo: 14.5,
    lastAction: "raise",
    explanationTitle: "Out of position vs HJ",
  },
  LJ_RAISE_CO: {
    position: "LJ",
    opponent: "CO",
    title: "LJ Open vs CO 3-bet",
    history:
      "You raised to 2.5 BB. HJ folded, CO 3-bet to 8.5 BB; BTN and both blinds folded.",
    heroBet: 2.5,
    currentBet: 8.5,
    minRaiseTo: 14.5,
    lastAction: "raise",
    explanationTitle: "Out of position vs CO",
  },
  LJ_RAISE_BTN: {
    position: "LJ",
    opponent: "BTN",
    title: "LJ Open vs BTN 3-bet",
    history:
      "You raised to 2.5 BB. HJ and CO folded, BTN 3-bet to 8.5 BB and both blinds folded.",
    heroBet: 2.5,
    currentBet: 8.5,
    minRaiseTo: 14.5,
    lastAction: "raise",
    explanationTitle: "Out of position vs BTN",
  },
  LJ_RAISE_SB: {
    position: "LJ",
    opponent: "SB",
    title: "LJ Open vs SB 3-bet",
    history:
      "You raised to 2.5 BB. HJ, CO and BTN folded, SB 3-bet to 10 BB and BB folded.",
    heroBet: 2.5,
    currentBet: 10,
    minRaiseTo: 17.5,
    lastAction: "raise",
    explanationTitle: "In position vs SB",
  },
  LJ_RAISE_BB: {
    position: "LJ",
    opponent: "BB",
    title: "LJ Open vs BB 3-bet",
    history:
      "You raised to 2.5 BB. HJ, CO, BTN and SB folded, then BB 3-bet to 10 BB.",
    heroBet: 2.5,
    currentBet: 10,
    minRaiseTo: 17.5,
    lastAction: "raise",
    explanationTitle: "In position vs BB",
  },
};

/** @typedef {import("./learn-types.js").OpeningPosition | keyof typeof FOLLOWUPS} SituationKey */

// Keep the playable situations explicit, independently of the range catalog.
/** @type {SituationKey[]} */
export const LEARN_SITUATION_KEYS = [
  "LJ",
  "HJ",
  "CO",
  "BTN",
  "SB",
  .../** @type {(keyof typeof FOLLOWUPS)[]} */ (Object.keys(FOLLOWUPS)),
];

const POSTED_BLINDS = { SB: bigBlinds(0.5), BB: bigBlinds(1) };

/**
 * @param {SituationKey} key
 * @returns {import('./learn-types.js').LearnSituation}
 */
export function learnSituation(key) {
  const followup =
    /** @type {Partial<Record<SituationKey, import('./learn-types.js').SituationDefinition<number>>>} */ (
      FOLLOWUPS
    )[key];
  const authored = followup ?? {
    position: /** @type {import("./learn-types.js").OpeningPosition} */ (key),
    title: "First In",
    history: "Everyone before you folded.",
    heroBet: key === "SB" ? 0.5 : 0,
    currentBet: 1,
    minRaiseTo: 2,
  };
  const situation = {
    ...authored,
    heroBet: bigBlinds(authored.heroBet),
    currentBet: bigBlinds(authored.currentBet),
    minRaiseTo: bigBlinds(authored.minRaiseTo),
  };
  /** @type {Partial<Record<import("./learn-types.js").Position, import("./learn-types.js").BigBlinds>>} */
  const bets = { ...POSTED_BLINDS, [situation.position]: situation.heroBet };
  if (situation.opponent) bets[situation.opponent] = situation.currentBet;
  const pot = Object.values(bets).reduce((sum, bet) => sum + bet, 0);
  return { ...situation, bets, pot: bigBlinds(pot) };
}
