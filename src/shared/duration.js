/**
 * Durations carry their unit in their type, so the checker rejects a count in
 * one unit where another is expected, and every conversion is a named call.
 *
 * The server's clock ticks once per second of game time (TIMER_SPEED only
 * shortens the wall-clock interval for tests), so a tick is one game second.
 *
 * @typedef {number & { readonly unit: "ticks" }} Ticks
 * @typedef {number & { readonly unit: "seconds" }} Seconds
 * @typedef {number & { readonly unit: "minutes" }} Minutes
 */

/**
 * @param {number} count
 * @returns {Ticks}
 */
export function ticks(count) {
  return /** @type {Ticks} */ (count);
}

/**
 * @param {number} count
 * @returns {Seconds}
 */
export function seconds(count) {
  return /** @type {Seconds} */ (count);
}

/**
 * @param {number} count
 * @returns {Minutes}
 */
export function minutes(count) {
  return /** @type {Minutes} */ (count);
}

/**
 * @param {Minutes} duration
 * @returns {Ticks}
 */
export function minutesToTicks(duration) {
  return ticks(duration * 60);
}

/**
 * @param {Ticks} duration
 * @returns {Minutes}
 */
export function ticksToMinutes(duration) {
  return minutes(duration / 60);
}

/**
 * Whole minutes between two ISO 8601 timestamps.
 * @param {string} start
 * @param {string} end
 * @returns {Minutes}
 */
export function minutesBetween(start, end) {
  return minutes(Math.round((Date.parse(end) - Date.parse(start)) / 60_000));
}

/**
 * @param {Ticks} duration
 * @returns {Seconds}
 */
export function ticksToSeconds(duration) {
  return seconds(duration);
}
