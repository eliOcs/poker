import * as z from "zod";
import * as Id from "./id.js";
import { Avatar } from "./avatar.js";

/**
 * @typedef {import('./id.js').Id} Id
 */

export const UserSettings = z.object({
  // Settings saved before the server checked them may hold any volume.
  volume: z.number().transform((volume) => Math.min(Math.max(volume, 0), 1)),
  vibration: z.boolean(),
  amountDisplay: z.enum(["default", "currency", "bb"]).optional(),
  avatar: Avatar.optional(),
});

/** @typedef {z.output<typeof UserSettings>} UserSettings */

/**
 * @typedef {object} User
 * @property {Id} id - Unique identifier
 * @property {string|undefined} name - Display name
 * @property {string|undefined} email - Verified sign-in email
 * @property {UserSettings} settings - User preferences
 */

/** @type {UserSettings} */
export const DEFAULT_SETTINGS = {
  volume: 0.75,
  vibration: true,
};

/**
 * Creates a new user with a unique ID
 * @returns {User}
 */
export function create() {
  return {
    id: Id.generate(),
    name: undefined,
    email: undefined,
    settings: { ...DEFAULT_SETTINGS },
  };
}
