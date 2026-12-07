import { createHash } from "node:crypto";
import * as z from "zod";
import {
  AVATAR_SCHEMA_VERSION,
  AVATAR_TYPES,
  BACKGROUND_COLORS,
  CLOTHES_COLORS,
  EYE_COLORS,
  HAIR_COLORS,
  SKIN_COLORS,
} from "../shared/avatar.js";

const fixed = z.literal([0]);
const adjustment = z.literal([-2, -1, 0, 1, 2]);
/**
 * @template {string} Color
 * @param {readonly Color[]} colors
 */
const color = (colors) => z.string().toLowerCase().pipe(z.literal(colors));
/**
 * @template {string} Type
 * @param {readonly Type[]} types
 */
const type = (types) => z.literal(types);

export const Avatar = z.strictObject({
  schemaVersion: z
    .literal(AVATAR_SCHEMA_VERSION)
    .default(AVATAR_SCHEMA_VERSION),
  background: z.strictObject({ color: color(BACKGROUND_COLORS) }),
  torso: z.strictObject({
    type: type(AVATAR_TYPES.torso),
    position: fixed,
    size: fixed,
  }),
  clothes: z.strictObject({
    type: type(AVATAR_TYPES.clothes),
    position: fixed,
    size: fixed,
    color: color(CLOTHES_COLORS),
  }),
  face: z.strictObject({
    type: type(AVATAR_TYPES.face),
    position: adjustment,
    horizontalPosition: adjustment,
    size: adjustment,
    rotation: adjustment,
    color: color(SKIN_COLORS),
  }),
  eyes: z.strictObject({
    type: type(AVATAR_TYPES.eyes),
    position: adjustment,
    spacing: adjustment,
    rotation: adjustment,
    size: adjustment,
    color: color(EYE_COLORS),
  }),
  eyebrows: z.strictObject({
    type: type(AVATAR_TYPES.eyebrows),
    position: adjustment,
    spacing: adjustment,
    size: adjustment,
    color: color(HAIR_COLORS),
  }),
  nose: z.strictObject({
    type: type(AVATAR_TYPES.nose),
    position: adjustment,
    horizontalPosition: adjustment,
    size: adjustment,
  }),
  mouth: z.strictObject({
    type: type(AVATAR_TYPES.mouth),
    position: adjustment,
    horizontalPosition: adjustment,
    size: adjustment,
  }),
  ears: z.strictObject({
    type: type(AVATAR_TYPES.ears),
    position: adjustment,
    spacing: adjustment,
    size: adjustment,
  }),
  hair: z.strictObject({
    type: type(AVATAR_TYPES.hair),
    position: adjustment,
    size: adjustment,
    color: color(HAIR_COLORS),
  }),
  facialHair: z.strictObject({
    type: type(AVATAR_TYPES.facialHair),
    position: adjustment,
    horizontalPosition: adjustment,
    size: adjustment,
    color: color(HAIR_COLORS),
  }),
});

/**
 * A random avatar. Like the avatar maker's randomize button, it moves each
 * adjustment at most one step from the default, which keeps faces tidy.
 * @param {() => number} random - Returns a number in [0, 1)
 */
export function randomAvatar(random) {
  /** @param {readonly unknown[]} values */
  const pick = (values) => values[Math.floor(random() * values.length)];
  /** @param {z.ZodLiteral | z.ZodPipe<z.ZodString, z.ZodLiteral>} field */
  const options = (field) =>
    [...(field instanceof z.ZodPipe ? field.out : field).values].filter(
      (value) => typeof value !== "number" || Math.abs(value) <= 1,
    );
  return Avatar.parse(
    Object.fromEntries(
      Object.entries(Avatar.shape).flatMap(([partId, part]) =>
        "shape" in part
          ? [
              [
                partId,
                Object.fromEntries(
                  Object.entries(part.shape).map(([property, field]) => [
                    property,
                    pick(options(field)),
                  ]),
                ),
              ],
            ]
          : [],
      ),
    ),
  );
}

const userRevisionCache = new WeakMap();

/**
 * @param {import('../shared/avatar.js').AvatarConfiguration} avatar - Canonical configuration from an input boundary.
 * @returns {string}
 */
export function getAvatarRevision(avatar) {
  return createHash("sha256")
    .update(JSON.stringify(avatar))
    .digest("base64url");
}

/**
 * @param {{ settings?: { avatar?: import('../shared/avatar.js').AvatarConfiguration } }} user
 * @returns {string|undefined}
 */
export function getUserAvatarRevision(user) {
  const avatar = user.settings?.avatar;
  if (avatar === undefined) return;
  const cached = userRevisionCache.get(user);
  if (cached?.avatar === avatar) return cached.revision;
  const revision = getAvatarRevision(avatar);
  userRevisionCache.set(user, { avatar, revision });
  return revision;
}
