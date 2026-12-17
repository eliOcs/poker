import * as z from "zod";
import { toCents } from "./to-cents.js";
import { create as createDeck } from "../deck.js";

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export const Card = z.enum(createDeck());

export const DollarsAsCents = z
  .number()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER / 100)
  .transform(toCents);

/** A UTC time as the files write it, which must name a real moment. */
export const UtcTimestamp = z
  .string()
  .regex(ISO_UTC_RE)
  .refine((text) => {
    const ms = Date.parse(text);
    return (
      !Number.isNaN(ms) &&
      new Date(ms).toISOString().startsWith(text.slice(0, 19))
    );
  }, "not a real time");

/**
 * Parses a value read from a file, naming the file in any error.
 * @template {z.ZodType} Schema
 * @param {Schema} schema
 * @param {unknown} value
 * @param {string} label
 * @returns {z.output<Schema>}
 */
export function parseFileValue(schema, value, label) {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(`invalid ${label}: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}
