import {
  AVATAR_SPRITE_PARTS,
  AVATAR_SPRITE_SIZE,
  findSpriteStyle,
} from "../shared/avatar-sprite-data.js";
import {
  drawPartLayers,
  drawSpriteBoundsLayers,
  getAlphaBounds,
} from "../shared/avatar-sprites.js";
import { AVATAR_CANVAS, createSpriteContext } from "./avatar-sprite-loader.js";

/**
 * @typedef {import('../shared/avatar.js').AvatarConfiguration} AvatarConfiguration
 * @typedef {import('../shared/avatar.js').AvatarPartId} AvatarPartId
 * @typedef {import('../shared/avatar-sprites.js').Bounds} Bounds
 */

const PIXEL_SIZE = AVATAR_SPRITE_SIZE;
const SHARED_PREVIEW_SCALE_PARTS = new Set(["face", "nose"]);
const FULL_SKIN_PREVIEW_PARTS = new Set(["eyes", "eyebrows", "nose", "mouth"]);
const OVAL_FACE_PREVIEW_PARTS = new Set(["ears", "hair", "facialHair"]);
/** @type {Map<AvatarPartId, number>} */
const sharedPreviewScales = new Map();
// getAlphaBounds reads it back, so keep it on the CPU instead of the GPU.
const previewContext = createSpriteContext({ willReadFrequently: true });
const previewCanvas = previewContext.canvas;

/**
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {string} type
 */
export function drawSpritePartPreview(context, avatar, partId, type) {
  const sprite = findSpriteStyle(partId, type);

  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  if (!sprite) {
    drawEmptyPreview(context);
    return true;
  }
  if (FULL_SKIN_PREVIEW_PARTS.has(partId)) {
    drawPreviewSkin(context, avatar.face.color);
  }

  previewContext.clearRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
  const previewAvatar = {
    ...avatar,
    face: OVAL_FACE_PREVIEW_PARTS.has(partId)
      ? { ...avatar.face, type: "oval" }
      : avatar.face,
    [partId]: { ...avatar[partId], type },
  };
  if (OVAL_FACE_PREVIEW_PARTS.has(partId)) {
    drawOvalFacePartPreview({
      context,
      sourceContext: previewContext,
      sourceCanvas: previewCanvas,
      avatar: previewAvatar,
      partId,
      drawPart: (partContext, partAvatar, part, direction) => {
        drawPartLayers(AVATAR_CANVAS, partContext, partAvatar, part, direction);
      },
    });
    return true;
  }
  drawPartLayers(AVATAR_CANVAS, previewContext, previewAvatar, partId);
  const bounds = getAlphaBounds(previewContext);
  const scale = getPreviewScale(partId, bounds);
  const width = Math.max(1, Math.round(bounds.width * scale));
  const height = Math.max(1, Math.round(bounds.height * scale));
  context.imageSmoothingEnabled = false;
  context.drawImage(
    previewCanvas,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    Math.round((context.canvas.width - width) / 2),
    Math.round((context.canvas.height - height) / 2),
    width,
    height,
  );
  return true;
}

/**
 * @param {AvatarPartId} partId
 * @param {Bounds} bounds
 */
function getPreviewScale(partId, bounds) {
  const fitWidth = partId === "face" ? 92 : 86;
  const fitHeight = partId === "face" ? 60 : 52;
  const fittedScale = Math.min(
    fitWidth / bounds.width,
    fitHeight / bounds.height,
  );
  if (!SHARED_PREVIEW_SCALE_PARTS.has(partId)) {
    return fittedScale;
  }
  const cachedScale = sharedPreviewScales.get(partId);
  if (cachedScale) return cachedScale;

  const context = AVATAR_CANVAS.bounds;
  let spriteMaxWidth = 0;
  let spriteMaxHeight = 0;
  const part = AVATAR_SPRITE_PARTS[partId];
  for (const [type, sprite] of Object.entries(part.styles)) {
    if (!sprite) continue;
    context.clearRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
    drawSpriteBoundsLayers(AVATAR_CANVAS, context, partId, type, sprite);
    const styleBounds = getAlphaBounds(context);
    spriteMaxWidth = Math.max(spriteMaxWidth, styleBounds.width);
    spriteMaxHeight = Math.max(spriteMaxHeight, styleBounds.height);
  }
  const scale = Math.min(
    fitWidth / spriteMaxWidth,
    fitHeight / spriteMaxHeight,
  );
  sharedPreviewScales.set(partId, scale);
  return scale;
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {string} color
 */
function drawPreviewSkin(context, color) {
  context.fillStyle = color;
  context.fillRect(0, 0, context.canvas.width, context.canvas.height);
}

/** @param {CanvasRenderingContext2D} context */
function drawEmptyPreview(context) {
  context.strokeStyle = "#777781";
  context.lineWidth = 5;
  context.beginPath();
  context.moveTo(31, 47);
  context.lineTo(65, 17);
  context.stroke();
}

/**
 * @param {object} params
 * @param {CanvasRenderingContext2D} params.context
 * @param {CanvasRenderingContext2D} params.sourceContext
 * @param {HTMLCanvasElement} params.sourceCanvas
 * @param {AvatarConfiguration} params.avatar
 * @param {AvatarPartId} params.partId
 * @param {(context: CanvasRenderingContext2D, avatar: AvatarConfiguration, partId: AvatarPartId, direction?: -1) => void} params.drawPart
 */
function drawOvalFacePartPreview({
  context,
  sourceContext,
  sourceCanvas,
  avatar,
  partId,
  drawPart,
}) {
  if (partId === "ears") {
    drawPart(sourceContext, avatar, "face");
    drawPart(sourceContext, avatar, "ears", -1);
    drawEarSpritePreview(context, sourceCanvas);
    return;
  }

  drawPart(sourceContext, avatar, partId);
  const partBounds = getAlphaBounds(sourceContext);
  sourceContext.clearRect(0, 0, sourceCanvas.width, sourceCanvas.height);
  drawPart(sourceContext, avatar, "face");
  drawPart(sourceContext, avatar, partId);
  drawBoundedSpritePreview(context, sourceCanvas, partBounds);
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {HTMLCanvasElement} sourceCanvas
 */
function drawEarSpritePreview(context, sourceCanvas) {
  context.imageSmoothingEnabled = false;
  context.drawImage(
    sourceCanvas,
    0,
    24,
    72,
    48,
    24,
    0,
    context.canvas.width,
    context.canvas.height,
  );
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {HTMLCanvasElement} sourceCanvas
 * @param {Bounds} bounds
 */
function drawBoundedSpritePreview(context, sourceCanvas, bounds) {
  const crop = getPartCrop(sourceCanvas, bounds);
  const scale = Math.min(
    context.canvas.width / crop.width,
    context.canvas.height / crop.height,
  );
  const outputWidth = Math.round(crop.width * scale);
  const outputHeight = Math.round(crop.height * scale);
  context.imageSmoothingEnabled = false;
  context.drawImage(
    sourceCanvas,
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    Math.round((context.canvas.width - outputWidth) / 2),
    Math.round((context.canvas.height - outputHeight) / 2),
    outputWidth,
    outputHeight,
  );
}

/**
 * @param {HTMLCanvasElement} sourceCanvas
 * @param {Bounds} bounds
 * @returns {Bounds}
 */
function getPartCrop(sourceCanvas, bounds) {
  const margin = 4;
  const x = Math.max(0, bounds.x - margin);
  const y = Math.max(0, bounds.y - margin);
  const right = Math.min(sourceCanvas.width, bounds.x + bounds.width + margin);
  const bottom = Math.min(
    sourceCanvas.height,
    bounds.y + bounds.height + margin,
  );
  const width = right - x;
  const height = bottom - y;
  const ratioUnit = Math.ceil(Math.max(width / 3, height / 2));
  const cropWidth = ratioUnit * 3;
  const cropHeight = ratioUnit * 2;
  if (cropWidth > sourceCanvas.width || cropHeight > sourceCanvas.height) {
    return { x, y, width, height };
  }
  return {
    x: clamp(
      Math.round(x + width / 2 - cropWidth / 2),
      0,
      sourceCanvas.width - cropWidth,
    ),
    y: clamp(
      Math.round(y + height / 2 - cropHeight / 2),
      0,
      sourceCanvas.height - cropHeight,
    ),
    width: cropWidth,
    height: cropHeight,
  };
}

/**
 * @param {number} value
 * @param {number} minimum
 * @param {number} maximum
 */
function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}
