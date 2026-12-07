import * as z from "zod";
import { toCents } from "./to-cents.js";

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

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
