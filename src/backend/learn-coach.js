import { Avatar, getAvatarRevision } from "./avatar.js";

/**
 * Charon, named after Pluto's largest moon, sits across the table in the
 * basics chapters: he plays the hand against the learner and teaches it.
 * A friendly veteran: an older face, a smile and a moustache.
 */
const avatar = Avatar.parse({
  background: { color: "#b294bb" },
  torso: { type: "torso", position: 0, size: 0 },
  clothes: { type: "shirt", position: 0, size: 0, color: "#3e7058" },
  face: {
    type: "oval",
    position: 0,
    horizontalPosition: 0,
    size: 0,
    rotation: 0,
    color: "#f2c9a5",
  },
  eyes: {
    type: "beady",
    position: -1,
    spacing: 0,
    rotation: 0,
    size: 1,
    color: "#777781",
  },
  eyebrows: {
    type: "soft",
    position: 1,
    spacing: 0,
    size: -1,
    color: "#77747b",
  },
  nose: { type: "c", position: -2, horizontalPosition: 0, size: 0 },
  mouth: { type: "smile", position: 0, horizontalPosition: 0, size: 0 },
  ears: { type: "small", position: 0, spacing: 0, size: 0 },
  hair: { type: "old", position: 1, size: 0, color: "#77747b" },
  facialHair: {
    type: "moustache",
    position: -2,
    horizontalPosition: 0,
    size: 0,
    color: "#77747b",
  },
});

/** His id is shorter than generated user ids, so it never collides. */
export const CHARON = {
  player: {
    id: "charon",
    name: "Charon",
    avatarRevision: getAvatarRevision(avatar),
  },
  avatar,
};

/**
 * @param {string} playerId
 * @returns {import('../shared/avatar.js').AvatarConfiguration|undefined}
 */
export function getCoachAvatar(playerId) {
  return playerId === CHARON.player.id ? CHARON.avatar : undefined;
}
