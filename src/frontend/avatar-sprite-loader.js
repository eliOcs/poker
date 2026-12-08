import { AVATAR_SPRITE_PARTS, findSpriteStyle } from "./avatar-sprite-data.js";

/**
 * @typedef {import('../shared/avatar.js').AvatarPartId} AvatarPartId
 * @typedef {-1 | 0 | 1} SpriteDirection
 */

/** @type {Map<string, HTMLImageElement>} */
const spriteImages = new Map();
/** @type {Map<string, Promise<HTMLImageElement>>} */
const spriteImagePromises = new Map();
/** @type {Promise<void>|undefined} */
let allSpritesPromise;

export function loadAllAvatarSprites() {
  allSpritesPromise ??= Promise.all(
    getAvatarPartIds().flatMap((partId) =>
      Object.keys(AVATAR_SPRITE_PARTS[partId].styles).flatMap((type) =>
        loadPartSprites(partId, type),
      ),
    ),
  )
    .then(() => undefined)
    .catch((error) => {
      allSpritesPromise = undefined;
      throw error;
    });
  return allSpritesPromise;
}

/** @param {import('../shared/avatar.js').AvatarConfiguration} avatar */
export function loadAvatarSprites(avatar) {
  return Promise.all(
    getAvatarSpriteReferences(avatar).map(({ partId, type, role, direction }) =>
      loadSpriteImage(partId, type, role, direction),
    ),
  ).then(() => undefined);
}

/** @param {import('../shared/avatar.js').AvatarConfiguration} avatar */
export function getAvatarSpritePaths(avatar) {
  return getAvatarSpriteReferences(avatar).map(
    ({ partId, type, role, direction }) =>
      getSpritePath(partId, type, role, direction),
  );
}

/**
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {string} role
 * @param {SpriteDirection} direction
 */
export function getAvatarSpriteImage(partId, type, role, direction) {
  // Drawing starts only after the selected sprites have loaded.
  return /** @type {HTMLImageElement} */ (
    spriteImages.get(getSpriteId(partId, type, role, direction))
  );
}

/** @param {import('../shared/avatar.js').AvatarConfiguration} avatar */
function getAvatarSpriteReferences(avatar) {
  return getAvatarPartIds().flatMap((partId) =>
    getPartSpriteReferences(partId, avatar[partId].type),
  );
}

function getAvatarPartIds() {
  // The sprite data has an entry for every avatar part and no other.
  return /** @type {AvatarPartId[]} */ (Object.keys(AVATAR_SPRITE_PARTS));
}

/**
 * @param {AvatarPartId} partId
 * @param {string} type
 */
function loadPartSprites(partId, type) {
  return getPartSpriteReferences(partId, type).map(({ role, direction }) =>
    loadSpriteImage(partId, type, role, direction),
  );
}

/**
 * @param {AvatarPartId} partId
 * @param {string} type
 */
function getPartSpriteReferences(partId, type) {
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
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {string} role
 * @param {SpriteDirection} direction
 * @returns {Promise<HTMLImageElement>}
 */
function loadSpriteImage(partId, type, role, direction) {
  const id = getSpriteId(partId, type, role, direction);
  const cachedImage = spriteImages.get(id);
  if (cachedImage) return Promise.resolve(cachedImage);
  const cachedPromise = spriteImagePromises.get(id);
  if (cachedPromise) return cachedPromise;

  const url = new URL(
    getSpritePath(partId, type, role, direction),
    window.location.origin,
  );
  const promise = loadImage(url)
    .then((image) => {
      spriteImages.set(id, image);
      return image;
    })
    .catch((error) => {
      spriteImagePromises.delete(id);
      throw error;
    });
  spriteImagePromises.set(id, promise);
  return promise;
}

/**
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {string} role
 * @param {SpriteDirection} direction
 */
function getSpritePath(partId, type, role, direction) {
  const directory = partId.replace(/([A-Z])/g, "-$1").toLowerCase();
  const side = direction < 0 ? "-left" : direction > 0 ? "-right" : "";
  return `/assets/avatar/${directory}/${type}-${role}${side}.png`;
}

/**
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {string} role
 * @param {SpriteDirection} direction
 */
function getSpriteId(partId, type, role, direction) {
  return `${partId}/${type}/${role}/${direction}`;
}

/**
 * @param {{ splitHorizontally?: true }} part
 * @returns {SpriteDirection[]}
 */
function getSpriteDirections(part) {
  return part.splitHorizontally ? [-1, 1] : [0];
}

/**
 * @param {URL} url
 * @returns {Promise<HTMLImageElement>}
 */
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener(
      "load",
      () => {
        resolve(image);
      },
      { once: true },
    );
    image.addEventListener(
      "error",
      () => {
        reject(new Error(`Could not load avatar sprite: ${url.pathname}`));
      },
      { once: true },
    );
    image.src = url.href;
  });
}
