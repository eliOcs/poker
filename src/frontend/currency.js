import { formatCurrency, hasCents } from "../shared/currency.js";

/** @typedef {import('../backend/poker/types.js').Cents} Cents */

/**
 * Format an amount in cents as a dollar number string (no $ symbol)
 * Omits decimals when the amount is a whole dollar
 * @param {Cents} amount
 * @returns {string} - Formatted number string (e.g., "1.50", "100")
 */
export function formatDollars(amount) {
  const dollars = amount / 100;
  return hasCents(amount) ? dollars.toFixed(2) : dollars.toFixed(0);
}

/**
 * Display table amounts in BB when a display blind is supplied.
 * @param {import("../backend/poker/types.js").Cents} amount
 * @param {import("../backend/poker/types.js").Cents} [displayBigBlind]
 */
export function formatAmount(amount, displayBigBlind = 0) {
  return displayBigBlind
    ? `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(amount / displayBigBlind)} BB`
    : formatCurrency(amount);
}

/**
 * Resolve the saved preference; lessons use BB and live games use currency by default.
 * @param {import("../backend/user.js").UserSettings|undefined} settings
 * @param {import("../backend/poker/types.js").Cents|undefined} bigBlind - None until a table or lesson loads
 * @param {boolean} [lesson]
 * @returns {import("../backend/poker/types.js").Cents|undefined}
 */
export function getDisplayBigBlind(settings, bigBlind, lesson = false) {
  const preference = settings?.amountDisplay ?? "default";
  return preference === "bb" || (preference === "default" && lesson)
    ? bigBlind
    : 0;
}
