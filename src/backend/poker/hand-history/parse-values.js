import { isValidCard } from "../deck.js";

/** @typedef {import("../deck.js").Card} Card */

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const MAX_SAFE_DOLLARS = Number.MAX_SAFE_INTEGER / 100;

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
export function parseRecord(value, label) {
  if (typeof value !== "object" || !value || Array.isArray(value)) {
    throw new Error(`invalid ${label}`);
  }
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {unknown[]}
 */
export function parseArray(value, label) {
  if (!Array.isArray(value)) throw new Error(`invalid ${label}`);
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
export function parseNonEmptyString(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`invalid ${label}`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
export function parseString(value, label) {
  if (typeof value !== "string") throw new Error(`invalid ${label}`);
  return value;
}

/**
 * @param {unknown} value
 * @param {number} min
 * @param {string} label
 * @returns {number}
 */
export function parseIntAtLeast(value, min, label) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min
  ) {
    throw new Error(`invalid ${label}`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {number}
 */
export function parsePositiveFiniteNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`invalid ${label}`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
export function parseIsoUtcTimestamp(value, label) {
  const text = parseNonEmptyString(value, label);
  const ms = ISO_UTC_RE.test(text) ? Date.parse(text) : Number.NaN;
  if (
    Number.isNaN(ms) ||
    !new Date(ms).toISOString().startsWith(text.slice(0, 19))
  ) {
    throw new Error(`invalid ${label}`);
  }
  return text;
}

/**
 * An amount in dollars that converts to whole cents.
 * @param {unknown} value
 * @param {string} label
 * @returns {number}
 */
export function parseDollars(value, label) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > MAX_SAFE_DOLLARS
  ) {
    throw new Error(`invalid ${label}`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Card[]}
 */
export function parseCards(value, label) {
  return parseArray(value, label).map((card) => {
    if (typeof card !== "string" || !isValidCard(card)) {
      throw new Error(`invalid card ${String(card)} in ${label}`);
    }
    return card;
  });
}
