import { AVATAR_SPRITE_PARTS, findSpriteStyle } from "./avatar-sprite-data.js";

/**
 * @typedef {import('./avatar.js').AvatarPartId} AvatarPartId
 * @typedef {-1 | 0 | 1} SpriteDirection
 * @typedef {{ partId: AvatarPartId, type: string, role: string, direction: SpriteDirection }} SpriteReference
 */

/**
 * The sprite images an avatar is drawn from.
 * @param {import('./avatar.js').AvatarConfiguration} avatar
 * @returns {SpriteReference[]}
 */
export function getAvatarSpriteReferences(avatar) {
  return getAvatarPartIds().flatMap((partId) =>
    getPartSpriteReferences(partId, avatar[partId].type),
  );
}

export function getAvatarPartIds() {
  // The sprite data has an entry for every avatar part and no other.
  return /** @type {AvatarPartId[]} */ (Object.keys(AVATAR_SPRITE_PARTS));
}

/**
 * @param {AvatarPartId} partId
 * @param {string} type
 * @returns {SpriteReference[]}
 */
export function getPartSpriteReferences(partId, type) {
  const sprite = findSpriteStyle(partId, type);
  if (!sprite) return [];
  return sprite.layers.flatMap(({ role }) =>
    getSpriteDirections(AVATAR_SPRITE_PARTS[partId]).map((direction) => ({
      partId,
      type,
      role,
      direction,
    })),
  );
}

/**
 * The sprite's path under the frontend's root.
 * @param {SpriteReference} sprite
 */
export function getSpritePath({ partId, type, role, direction }) {
  const directory = partId.replace(/([A-Z])/g, "-$1").toLowerCase();
  const side = direction < 0 ? "-left" : direction > 0 ? "-right" : "";
  return `/assets/avatar/${directory}/${type}-${role}${side}.png`;
}

/** @param {SpriteReference} sprite */
export function getSpriteId({ partId, type, role, direction }) {
  return `${partId}/${type}/${role}/${direction}`;
}

/**
 * @param {{ splitHorizontally?: true }} part
 * @returns {SpriteDirection[]}
 */
function getSpriteDirections(part) {
  return part.splitHorizontally ? [-1, 1] : [0];
}
