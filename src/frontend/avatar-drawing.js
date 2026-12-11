import { AVATAR_SPRITE_SIZE } from "../shared/avatar-sprite-data.js";
import { drawSpriteAvatar } from "../shared/avatar-sprites.js";
import { AVATAR_CANVAS } from "./avatar-sprite-loader.js";
import { drawSpritePartPreview } from "./avatar-sprite-preview.js";
import { drawPixelated } from "./canvas-pixel-renderer.js";

/**
 * Draw an avatar from plain configuration data.
 *
 * @param {CanvasRenderingContext2D} context
 * @param {import('../shared/avatar.js').AvatarConfiguration} avatar
 */
export function drawAvatar(context, avatar) {
  drawPixelated(context, AVATAR_SPRITE_SIZE, (pixelContext) => {
    drawSpriteAvatar(AVATAR_CANVAS, pixelContext, avatar);
  });
}

/**
 * Draw one avatar feature for a style-selection thumbnail.
 *
 * @param {CanvasRenderingContext2D} context
 * @param {import('../shared/avatar.js').AvatarConfiguration} avatar
 * @param {import('../shared/avatar.js').AvatarPartId} partId
 * @param {string} type
 */
export function drawAvatarPartPreview(context, avatar, partId, type) {
  drawSpritePartPreview(context, avatar, partId, type);
}
