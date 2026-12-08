import * as z from "zod";
import { BUY_IN_BIG_BLINDS } from "./poker/stakes.js";

/** @type {z.ZodType<import('./poker/types.js').Cents, import('./poker/types.js').Cents>} */
const cents = z.int().min(0);

const correlationId = z.string().regex(/\S/, "must not be empty");

/** What every message may carry, read first so even a refused one is answered. */
export const MessageEnvelope = z.object({
  actionId: correlationId.optional(),
});

const PreAction = z.discriminatedUnion("type", [
  z.object({ action: z.literal("preAction"), type: z.literal("checkFold") }),
  z.object({
    action: z.literal("preAction"),
    type: z.literal("callAmount"),
    amount: cents,
  }),
]);

/** An intent a client sends over its WebSocket. */
export const ClientMessage = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ping"), pingId: correlationId.optional() }),
  z.object({
    action: z.literal("emote"),
    emoji: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("chat"),
    message: z
      .string()
      .trim()
      .min(1)
      .transform((message) => message.slice(0, 100)),
  }),
  PreAction,
  z.object({ action: z.literal("clearPreAction") }),
  z.object({ action: z.literal(["bet", "raise"]), amount: cents }),
  z.object({
    action: z.literal("buyIn"),
    amount: z.int().min(BUY_IN_BIG_BLINDS.min).max(BUY_IN_BIG_BLINDS.max),
  }),
  z.object({ action: z.literal("toggleShowCard"), card: z.literal([0, 1]) }),
  z.object({
    action: z.literal([
      "check",
      "call",
      "fold",
      "allIn",
      "showCard1",
      "showCard2",
      "showBothCards",
      "muck",
      "start",
      "sitOut",
      "cancelSitOut",
      "sitIn",
      "leave",
      "callClock",
    ]),
  }),
  z.object({ action: z.literal("sit") }),
  z.object({ action: z.literal("rebuy") }),
]);

/**
 * @typedef {z.output<typeof ClientMessage>} ClientMessageType
 * @typedef {z.input<typeof ClientMessage>} ClientMessageInput
 */
