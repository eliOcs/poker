import {
  AVATAR_SPRITE_PARTS,
  AVATAR_SPRITE_SIZE,
} from "../shared/avatar-sprite-data.js";
import { createAvatarCanvas } from "../shared/avatar-sprites.js";
import {
  getAvatarPartIds,
  getAvatarSpriteReferences,
  getPartSpriteReferences,
  getSpriteId,
  getSpritePath,
} from "../shared/avatar-sprite-files.js";
import { assetUrl } from "./asset-url.js";

/**
 * @typedef {import('../shared/avatar-sprite-files.js').SpriteReference} SpriteReference
 */

/** @type {Map<string, HTMLImageElement>} */
const spriteImages = new Map();
/** @type {Map<string, Promise<HTMLImageElement>>} */
const spriteImagePromises = new Map();
/** @type {Promise<void>|undefined} */
let allSpritesPromise;

/** @param {CanvasRenderingContext2DSettings} [settings] */
export function createSpriteContext(settings) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = AVATAR_SPRITE_SIZE;
  // A new canvas always has a 2D context to give.
  return /** @type {CanvasRenderingContext2D} */ (
    canvas.getContext("2d", settings)
  );
}

/** Draws avatars on the browser's canvas from the sprites loaded here. */
export const AVATAR_CANVAS = createAvatarCanvas(
  createSpriteContext,
  getAvatarSpriteImage,
);

export function loadAllAvatarSprites() {
  allSpritesPromise ??= Promise.all(
    getAvatarPartIds().flatMap((partId) =>
      Object.keys(AVATAR_SPRITE_PARTS[partId].styles).flatMap((type) =>
        getPartSpriteReferences(partId, type).map(loadSpriteImage),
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
    getAvatarSpriteReferences(avatar).map(loadSpriteImage),
  ).then(() => undefined);
}

/** @param {import('../shared/avatar.js').AvatarConfiguration} avatar */
export function getAvatarSpritePaths(avatar) {
  return getAvatarSpriteReferences(avatar).map(getSpritePath);
}

/** @param {SpriteReference} sprite */
function getAvatarSpriteImage(sprite) {
  // Drawing starts only after the selected sprites have loaded.
  return /** @type {HTMLImageElement} */ (
    spriteImages.get(getSpriteId(sprite))
  );
}

/**
 * @param {SpriteReference} sprite
 * @returns {Promise<HTMLImageElement>}
 */
function loadSpriteImage(sprite) {
  const id = getSpriteId(sprite);
  const cachedImage = spriteImages.get(id);
  if (cachedImage) return Promise.resolve(cachedImage);
  const cachedPromise = spriteImagePromises.get(id);
  if (cachedPromise) return cachedPromise;

  const url = new URL(assetUrl(getSpritePath(sprite)));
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
