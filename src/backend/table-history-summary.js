import { BOTS } from "./bot-roster.js";
import { playerDisplayName } from "./poker/hand-history/view.js";
import { toCents } from "./poker/hand-history/to-cents.js";

/**
 * What a link to a table's hand history tells anyone: the game it was, who
 * played in it and since when.
 * @typedef {import("./poker/types.js").Cents} Cents
 * @typedef {import("./poker/hand-history/index.js").OHHHand} OHHHand
 * @typedef {{ handCount: number, players: string[], startedAt: string }} PlayedHands
 * @typedef {PlayedHands & { kind: "cash", stakes: { small: Cents, big: Cents }, seats: number }} CashHistory
 * @typedef {PlayedHands & { kind: "bots", learner: string | null }} BotsHistory
 * @typedef {PlayedHands & { kind: "sitngo", buyIn: Cents, seats: number }} SitAndGoHistory
 * @typedef {PlayedHands & { kind: "mtt", buyIn: Cents, tournamentName: string, tableName: string }} MttTableHistory
 * @typedef {CashHistory | BotsHistory | SitAndGoHistory | MttTableHistory} TableHistory
 */

const BOT_IDS = new Set(BOTS.map((bot) => bot.player.id));

/**
 * @param {[OHHHand, ...OHHHand[]]} hands - a table's, in the order played
 * @returns {TableHistory}
 */
export function summarizeTableHistory(hands) {
  const [first] = hands;
  const everyone = new Map(
    hands.flatMap((hand) =>
      hand.players.map((player) => [player.id, playerDisplayName(player)]),
    ),
  );
  const played = {
    handCount: hands.length,
    players: [...everyone.values()],
    startedAt: first.start_date_utc,
  };
  const info = first.tournament_info;
  if (info?.type === "MTT") {
    return {
      ...played,
      kind: "mtt",
      buyIn: toCents(info.buyin_amount),
      tournamentName: info.name,
      // A tournament's tables are named.
      tableName: /** @type {string} */ (first.table_name),
    };
  }
  if (info) {
    return {
      ...played,
      kind: "sitngo",
      buyIn: toCents(info.buyin_amount),
      seats: first.table_size,
    };
  }
  if (first.players.some((player) => BOT_IDS.has(player.id))) {
    // A bot table seats its learner among the bots.
    const learner = /** @type {OHHHand["players"][number]} */ (
      first.players.find((player) => !BOT_IDS.has(player.id))
    );
    return { ...played, kind: "bots", learner: learner.name };
  }
  return {
    ...played,
    kind: "cash",
    stakes: {
      small: toCents(first.small_blind_amount),
      big: toCents(first.big_blind_amount),
    },
    seats: first.table_size,
  };
}
