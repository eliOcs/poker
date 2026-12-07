import * as z from "zod";
import * as Stakes from "./poker/stakes.js";
import * as Tournament from "../shared/tournament.js";
import { Avatar } from "./avatar.js";

/** @param {2 | 6 | 9} seats */
const tableSize = (seats) => z.literal([2, 6, 9]).default(seats);

const buyIn = z
  .literal(Tournament.BUYIN_PRESETS.map((preset) => preset.amount))
  .default(Tournament.DEFAULT_BUYIN.amount);

const speed = z
  .enum(Tournament.TOURNAMENT_SPEED_PRESETS.map((preset) => preset.value))
  .default(Tournament.DEFAULT_TOURNAMENT_SPEED);

export const CashTableRequest = z
  .object({
    seats: tableSize(9),
    small: z.int().default(Stakes.DEFAULT.small),
    big: z.int().default(Stakes.DEFAULT.big),
  })
  .refine(Stakes.isValidPreset, "blinds must be one of the stakes offered");

/** Opens a Sit & Go, or an MTT whose seats are its table size. */
export const TournamentRequest = z.object({
  seats: tableSize(6),
  buyIn,
  speed,
});

export const TournamentRenameRequest = z.object({
  name: z.string().optional(),
});

export const UserUpdateRequest = z.object({
  name: z
    .string()
    .transform((name) => name.trim().substring(0, 20) || undefined)
    .optional(),
  settings: z
    .object({
      volume: z.number().min(0).max(1).optional(),
      vibration: z.boolean().optional(),
      amountDisplay: z.enum(["default", "currency", "bb"]).optional(),
      // JSON requires null to distinguish removal from an omitted setting.
      avatar: Avatar.nullable().optional(),
    })
    .optional(),
});
