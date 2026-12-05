import { randomBytes } from "crypto";

/**
 * Unique identifier type for games and players.
 * Time-sortable: IDs created later sort after earlier ones.
 *
 * @typedef {string} Id
 */

/** @returns {Id} */
export function generate() {
  const timestamp = Date.now().toString(36).padStart(8, "0");
  const random = randomBytes(6).toString("hex");
  return timestamp + random;
}
