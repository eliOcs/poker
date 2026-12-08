import {
  AVATAR_SPRITE_PARTS,
  AVATAR_SPRITE_SIZE,
  PART_ADJUSTMENTS,
  findSpriteStyle,
} from "./avatar-sprite-data.js";
import {
  drawOvalFacePartPreview,
  getAlphaBounds,
} from "./avatar-sprite-preview.js";
import { getAvatarSpriteImage } from "./avatar-sprite-loader.js";

/**
 * @typedef {import('../shared/avatar.js').AvatarConfiguration} AvatarConfiguration
 * @typedef {import('../shared/avatar.js').AvatarPartId} AvatarPartId
 * @typedef {import('./avatar-sprite-data.js').SpriteStyle} SpriteStyle
 * @typedef {import('./avatar-sprite-data.js').PartAdjustment} PartAdjustment
 * @typedef {import('./avatar-sprite-data.js').SingleAdjustment} SingleAdjustment
 * @typedef {import('./avatar-sprite-data.js').PairedAdjustment} PairedAdjustment
 * @typedef {import('./avatar-sprite-data.js').SourcePositionedAdjustment} SourcePositionedAdjustment
 * @typedef {import('./avatar-sprite-loader.js').SpriteDirection} SpriteDirection
 * @typedef {import('./avatar-sprite-preview.js').Bounds} Bounds
 * @typedef {{ type: string, position: number, size: number, horizontalPosition?: number, spacing?: number, rotation?: number }} AdjustablePart
 */

const PIXEL_SIZE = AVATAR_SPRITE_SIZE;
const DARK = "#151522";
const WHITE = "#f5f0e6";
const ACCENT = "#b54835";
const WHITE_LAYER_ROLES = new Set(["sclera", "teeth"]);
const SHARED_PREVIEW_SCALE_PARTS = new Set(["face", "nose"]);
const FULL_SKIN_PREVIEW_PARTS = new Set(["eyes", "eyebrows", "nose", "mouth"]);
const BEARD_TYPES = new Set(["neckbeard", "beard", "beardCurly"]);
const OVAL_FACE_PREVIEW_PARTS = new Set(["ears", "hair", "facialHair"]);
/** @type {Map<string, { x: number, y: number }>} */
const spriteCenters = new Map();
/** @type {Map<AvatarPartId, number>} */
const sharedPreviewScales = new Map();
const tintContext = createSpriteContext();
// getAlphaBounds reads these back, so keep them on the CPU instead of the GPU.
const previewContext = createSpriteContext({ willReadFrequently: true });
const boundsContext = createSpriteContext({ willReadFrequently: true });
const tintCanvas = tintContext.canvas;
const previewCanvas = previewContext.canvas;

/** @param {CanvasRenderingContext2DSettings} [settings] */
function createSpriteContext(settings) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = PIXEL_SIZE;
  const context = canvas.getContext("2d", settings);
  if (!context) throw new Error("Avatar sprite canvas context unavailable");
  return context;
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 */
export function drawSpriteAvatar(context, avatar) {
  drawAdjustedPart(context, avatar, "torso");
  drawAdjustedPart(context, avatar, "clothes");
  drawAdjustedPart(context, avatar, "face");
  drawAdjustedPart(context, avatar, "eyes");
  drawAdjustedPart(context, avatar, "eyebrows");
  drawAdjustedPart(context, avatar, "nose");
  const beardBehindMouth = BEARD_TYPES.has(avatar.facialHair.type);
  if (beardBehindMouth) drawAdjustedPart(context, avatar, "facialHair");
  drawAdjustedPart(context, avatar, "mouth");
  if (!beardBehindMouth) drawAdjustedPart(context, avatar, "facialHair");
  drawAdjustedPart(context, avatar, "hair");
  drawAdjustedPart(context, avatar, "ears");
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 */
export function drawSpritePart(context, avatar, partId) {
  drawAdjustedPart(context, avatar, partId);
}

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
      drawPart: drawPartLayers,
    });
    return true;
  }
  drawPartLayers(previewContext, previewAvatar, partId);
  const bounds = getAlphaBounds(previewContext);
  if (!bounds) {
    throw new Error(`Avatar sprite has no visible pixels: ${partId}/${type}`);
  }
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

  const context = boundsContext;
  let spriteMaxWidth = 0;
  let spriteMaxHeight = 0;
  const part = AVATAR_SPRITE_PARTS[partId];
  for (const [type, sprite] of Object.entries(part.styles)) {
    if (!sprite) continue;
    context.clearRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
    drawSpriteBoundsLayers(context, partId, type, sprite);
    const styleBounds = getAlphaBounds(context);
    if (!styleBounds) {
      throw new Error(`Avatar sprite has no visible pixels: ${partId}/${type}`);
    }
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
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 */
function drawAdjustedPart(context, avatar, partId) {
  /** @type {AdjustablePart} */
  const part = avatar[partId];
  if (!findSpriteStyle(partId, part.type)) return;
  const adjustment = PART_ADJUSTMENTS[partId];
  if (adjustment.paired) {
    drawPairedPart(context, avatar, partId, part, adjustment);
    return;
  }
  if (adjustment.preserveSourcePosition) {
    drawSourcePositionedPart(context, avatar, partId, part, adjustment);
    return;
  }

  drawSinglePart(context, avatar, partId, part, adjustment);
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {AdjustablePart} part
 * @param {SourcePositionedAdjustment} adjustment
 */
function drawSourcePositionedPart(context, avatar, partId, part, adjustment) {
  const scale = 1 + part.size * adjustment.sizeStep;
  context.save();
  context.translate(
    PIXEL_SIZE / 2 +
      (part.horizontalPosition ?? 0) * adjustment.horizontalPositionStep,
    PIXEL_SIZE / 2 + part.position * adjustment.positionStep,
  );
  context.scale(scale, scale);
  context.translate(-PIXEL_SIZE / 2, -PIXEL_SIZE / 2);
  drawPartLayers(context, avatar, partId);
  context.restore();
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {AdjustablePart} part
 * @param {PairedAdjustment} adjustment
 */
function drawPairedPart(context, avatar, partId, part, adjustment) {
  for (const direction of /** @type {const} */ ([-1, 1])) {
    const center = getPartCenter(partId, part.type, direction);
    context.save();
    context.translate(
      center.x + direction * (part.spacing ?? 0) * adjustment.spacingStep,
      center.y + part.position * adjustment.positionStep,
    );
    context.rotate(
      direction * ((part.rotation ?? 0) * adjustment.rotationStep),
    );
    const scale = 1 + part.size * adjustment.sizeStep;
    context.scale(scale, scale);
    context.translate(-center.x, -center.y);
    drawPartLayers(context, avatar, partId, direction);
    context.restore();
  }
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {AdjustablePart} part
 * @param {SingleAdjustment} adjustment
 */
function drawSinglePart(context, avatar, partId, part, adjustment) {
  const center = getPartCenter(partId, part.type, 0);
  context.save();
  context.translate(
    center.x +
      (part.horizontalPosition ?? 0) * (adjustment.horizontalPositionStep ?? 0),
    center.y + part.position * adjustment.positionStep,
  );
  context.rotate((part.rotation ?? 0) * adjustment.rotationStep);
  const scale = 1 + part.size * adjustment.sizeStep;
  context.scale(scale, scale);
  context.translate(-center.x, -center.y);
  drawPartLayers(context, avatar, partId);
  context.restore();
}

/**
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {SpriteDirection} direction
 */
function getPartCenter(partId, type, direction) {
  const id = `${partId}/${type}/${direction}`;
  const cached = spriteCenters.get(id);
  if (cached) return cached;

  // Only parts with a sprite for their style are drawn.
  const sprite = /** @type {SpriteStyle} */ (findSpriteStyle(partId, type));
  const context = boundsContext;
  context.clearRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
  drawSpriteBoundsLayers(context, partId, type, sprite);

  const minX = direction > 0 ? PIXEL_SIZE / 2 : 0;
  const maxX = direction < 0 ? PIXEL_SIZE / 2 : PIXEL_SIZE;
  const bounds = getAlphaBounds(context, minX, maxX);
  if (!bounds) {
    throw new Error(`Avatar sprite has no visible pixels: ${partId}/${type}`);
  }
  const center = {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  };
  spriteCenters.set(id, center);
  return center;
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {SpriteStyle} sprite
 */
function drawSpriteBoundsLayers(context, partId, type, sprite) {
  for (const { role } of sprite.layers) {
    for (const { image } of getSpriteLayerImages(partId, type, role)) {
      context.drawImage(image, 0, 0);
    }
  }
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {SpriteDirection} [direction]
 */
function drawPartLayers(context, avatar, partId, direction = 0) {
  const part = avatar[partId];
  // Only parts with a sprite for their style are drawn.
  const sprite = /** @type {SpriteStyle} */ (
    findSpriteStyle(partId, part.type)
  );
  for (const { role } of sprite.layers) {
    for (const layer of getSpriteLayerImages(
      partId,
      part.type,
      role,
      direction,
    )) {
      drawTintedLayer(
        context,
        layer.image,
        getLayerColor(avatar, partId, role),
        layer.cropDirection,
      );
    }
  }
}

/**
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {string} role
 * @param {SpriteDirection} [direction]
 */
function getSpriteLayerImages(partId, type, role, direction = 0) {
  const part = AVATAR_SPRITE_PARTS[partId];
  /** @type {SpriteDirection[]} */
  const directions = part.splitHorizontally
    ? direction === 0
      ? [-1, 1]
      : [direction]
    : [0];
  return directions.map((imageDirection) => ({
    image: getAvatarSpriteImage(partId, type, role, imageDirection),
    cropDirection: part.splitHorizontally ? 0 : direction,
  }));
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {HTMLImageElement} image
 * @param {string} color
 * @param {SpriteDirection} direction
 */
function drawTintedLayer(context, image, color, direction) {
  tintContext.clearRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
  tintContext.globalCompositeOperation = "source-over";
  tintContext.drawImage(image, 0, 0);
  tintContext.globalCompositeOperation = "source-in";
  tintContext.fillStyle = color;
  tintContext.fillRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
  tintContext.globalCompositeOperation = "source-over";
  context.imageSmoothingEnabled = false;
  const halfSize = PIXEL_SIZE / 2;
  if (direction < 0) {
    context.drawImage(
      tintCanvas,
      0,
      0,
      halfSize,
      PIXEL_SIZE,
      0,
      0,
      halfSize,
      PIXEL_SIZE,
    );
  } else if (direction > 0) {
    context.drawImage(
      tintCanvas,
      halfSize,
      0,
      halfSize,
      PIXEL_SIZE,
      halfSize,
      0,
      halfSize,
      PIXEL_SIZE,
    );
  } else {
    context.drawImage(tintCanvas, 0, 0);
  }
}

/**
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {string} role
 */
function getLayerColor(avatar, partId, role) {
  if (role === "skin" || partId === "nose") {
    return getSkinLayerColor(avatar.face.color, partId);
  }
  if (WHITE_LAYER_ROLES.has(role)) return WHITE;
  if (role === "iris") return avatar.eyes.color;
  if (role === "background" || role === "foreground") {
    // Only hair and facial hair have background and foreground layers.
    const hair = avatar[/** @type {"hair" | "facialHair"} */ (partId)];
    return getHairLayerColor(hair.color, role);
  }
  if (role === "color") return getColorLayerColor(avatar, partId);
  if (role === "tongue") return ACCENT;
  if (role === "contour") return getContourLayerColor(avatar, partId);
  return getPartColor(avatar, partId);
}

/**
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 */
function getPartColor(avatar, partId) {
  if (partId === "eyebrows" || partId === "hair" || partId === "facialHair") {
    return avatar[partId].color;
  }
  return DARK;
}

/**
 * @param {string} color
 * @param {AvatarPartId} partId
 */
function getSkinLayerColor(color, partId) {
  return partId === "nose" ? shade(color, -34) : color;
}

/**
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 */
function getColorLayerColor(avatar, partId) {
  return partId === "clothes" ? avatar.clothes.color : ACCENT;
}

/**
 * @param {string} color
 * @param {"background" | "foreground"} role
 */
function getHairLayerColor(color, role) {
  return role === "foreground" ? shade(color, 24) : color;
}

/**
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 */
function getContourLayerColor(avatar, partId) {
  if (partId === "clothes") return shade(avatar.clothes.color, -34);
  if (["face", "ears", "torso"].includes(partId)) {
    return shade(avatar.face.color, -34);
  }
  return DARK;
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
 * @param {string} color
 * @param {number} amount
 */
function shade(color, amount) {
  const value = Number.parseInt(color.slice(1), 16);
  const red = Math.max(0, Math.min(255, (value >> 16) + amount));
  const green = Math.max(0, Math.min(255, ((value >> 8) & 0xff) + amount));
  const blue = Math.max(0, Math.min(255, (value & 0xff) + amount));
  return `rgb(${red}, ${green}, ${blue})`;
}
