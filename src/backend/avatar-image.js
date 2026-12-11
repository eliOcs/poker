import { createCanvas, loadImage } from "@napi-rs/canvas";
import { AVATAR_SPRITE_SIZE } from "../shared/avatar-sprite-data.js";
import {
  getAvatarSpriteReferences,
  getSpriteId,
  getSpritePath,
} from "../shared/avatar-sprite-files.js";
import {
  createAvatarCanvas,
  drawSpriteAvatar,
} from "../shared/avatar-sprites.js";

/**
 * @typedef {import("@napi-rs/canvas").Canvas} Canvas
 * @typedef {import("../shared/avatar.js").AvatarConfiguration} AvatarConfiguration
 * @typedef {import("../shared/avatar-sprite-files.js").SpriteReference} SpriteReference
 */

/** @type {Map<string, import("@napi-rs/canvas").Image>} */
const sprites = new Map();

const SERVER_AVATAR_CANVAS = createAvatarCanvas(
  () => asBrowserContext(createSquare()),
  (sprite) =>
    /** @type {CanvasImageSource} */ (
      /** @type {unknown} */ (sprites.get(getSpriteId(sprite)))
    ),
);

/**
 * Draws an avatar at the sprite size, as the browser does.
 * @param {AvatarConfiguration} avatar
 * @returns {Promise<Canvas>}
 */
export async function drawAvatarImage(avatar) {
  await Promise.all(getAvatarSpriteReferences(avatar).map(loadSprite));
  const canvas = createSquare();
  drawSpriteAvatar(SERVER_AVATAR_CANVAS, asBrowserContext(canvas), avatar);
  return canvas;
}

function createSquare() {
  return createCanvas(AVATAR_SPRITE_SIZE, AVATAR_SPRITE_SIZE);
}

/**
 * @napi-rs/canvas implements the browser's 2D context, typed apart from it.
 * @param {Canvas} canvas
 */
function asBrowserContext(canvas) {
  return /** @type {CanvasRenderingContext2D} */ (
    /** @type {unknown} */ (canvas.getContext("2d"))
  );
}

/** @param {SpriteReference} sprite */
async function loadSprite(sprite) {
  const id = getSpriteId(sprite);
  if (sprites.has(id)) return;
  sprites.set(id, await loadImage(`src/frontend${getSpritePath(sprite)}`));
}
