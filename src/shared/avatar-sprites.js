import {
  AVATAR_SPRITE_PARTS,
  AVATAR_SPRITE_SIZE,
  PART_ADJUSTMENTS,
  findSpriteStyle,
} from "./avatar-sprite-data.js";

/**
 * @typedef {import('./avatar.js').AvatarConfiguration} AvatarConfiguration
 * @typedef {import('./avatar.js').AvatarPartId} AvatarPartId
 * @typedef {import('./avatar-sprite-data.js').SpriteStyle} SpriteStyle
 * @typedef {import('./avatar-sprite-data.js').SingleAdjustment} SingleAdjustment
 * @typedef {import('./avatar-sprite-data.js').PairedAdjustment} PairedAdjustment
 * @typedef {import('./avatar-sprite-data.js').SourcePositionedAdjustment} SourcePositionedAdjustment
 * @typedef {import('./avatar-sprite-files.js').SpriteDirection} SpriteDirection
 * @typedef {import('./avatar-sprite-files.js').SpriteReference} SpriteReference
 * @typedef {{ x: number, y: number, width: number, height: number }} Bounds
 * @typedef {{ type: string, position: number, size: number, horizontalPosition?: number, spacing?: number, rotation?: number }} AdjustablePart
 * @typedef {AdjustablePart & { spacing: number }} PairedPart
 * @typedef {AdjustablePart & { horizontalPosition: number }} SourcePositionedPart
 */

/**
 * What avatars are drawn with: the browser's canvas or the server's.
 * @typedef {object} AvatarCanvas
 * @property {CanvasRenderingContext2D} tint - Scratch square a layer is tinted on
 * @property {CanvasRenderingContext2D} bounds - Scratch square read back to measure sprites
 * @property {(sprite: SpriteReference) => CanvasImageSource} getSpriteImage - Of a sprite loaded before drawing
 * @property {Map<string, { x: number, y: number }>} centers
 */

const PIXEL_SIZE = AVATAR_SPRITE_SIZE;
const DARK = "#151522";
const WHITE = "#f5f0e6";
const ACCENT = "#b54835";
const WHITE_LAYER_ROLES = new Set(["sclera", "teeth"]);
const BEARD_TYPES = new Set(["neckbeard", "beard", "beardCurly"]);

/**
 * @param {(settings?: CanvasRenderingContext2DSettings) => CanvasRenderingContext2D} createSquare - A blank square of the sprite size
 * @param {AvatarCanvas["getSpriteImage"]} getSpriteImage
 * @returns {AvatarCanvas}
 */
export function createAvatarCanvas(createSquare, getSpriteImage) {
  return {
    tint: createSquare(),
    // getAlphaBounds reads it back, so keep it on the CPU instead of the GPU.
    bounds: createSquare({ willReadFrequently: true }),
    getSpriteImage,
    centers: new Map(),
  };
}

/**
 * Draws a whole avatar, background included, at the sprite size.
 * @param {AvatarCanvas} canvas
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 */
export function drawSpriteAvatar(canvas, context, avatar) {
  context.fillStyle = avatar.background.color;
  context.fillRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
  /** @param {AvatarPartId} partId */
  const draw = (partId) => {
    drawSpritePart(canvas, context, avatar, partId);
  };
  draw("torso");
  draw("clothes");
  draw("face");
  draw("eyes");
  draw("eyebrows");
  draw("nose");
  const beardBehindMouth = BEARD_TYPES.has(avatar.facialHair.type);
  if (beardBehindMouth) draw("facialHair");
  draw("mouth");
  if (!beardBehindMouth) draw("facialHair");
  draw("hair");
  draw("ears");
}

/**
 * @param {AvatarCanvas} canvas
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 */
export function drawSpritePart(canvas, context, avatar, partId) {
  /** @type {AdjustablePart} */
  const part = avatar[partId];
  if (!findSpriteStyle(partId, part.type)) return;
  const adjustment = PART_ADJUSTMENTS[partId];
  // The avatar schema gives paired parts a spacing and source-positioned
  // parts a horizontal position.
  if (adjustment.paired) {
    const paired = /** @type {PairedPart} */ (part);
    drawPairedPart(canvas, context, avatar, partId, paired, adjustment);
    return;
  }
  if (adjustment.preserveSourcePosition) {
    const positioned = /** @type {SourcePositionedPart} */ (part);
    drawSourcePositionedPart(
      canvas,
      context,
      avatar,
      partId,
      positioned,
      adjustment,
    );
    return;
  }

  drawSinglePart(canvas, context, avatar, partId, part, adjustment);
}

/**
 * Measures a drawn sprite; every sprite asset has visible pixels.
 * @param {CanvasRenderingContext2D} context
 * @param {number} [minSearchX]
 * @param {number} [maxSearchX]
 * @returns {Bounds}
 */
export function getAlphaBounds(
  context,
  minSearchX = 0,
  maxSearchX = context.canvas.width,
) {
  const { data, width, height } = context.getImageData(
    0,
    0,
    context.canvas.width,
    context.canvas.height,
  );
  let minX = maxSearchX;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = minSearchX; x < maxSearchX; x += 1) {
      if (data[(y * width + x) * 4 + 3] === 0) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * @param {AvatarCanvas} canvas
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {SourcePositionedPart} part
 * @param {SourcePositionedAdjustment} adjustment
 */
function drawSourcePositionedPart(
  canvas,
  context,
  avatar,
  partId,
  part,
  adjustment,
) {
  const scale = 1 + part.size * adjustment.sizeStep;
  context.save();
  context.translate(
    PIXEL_SIZE / 2 +
      part.horizontalPosition * adjustment.horizontalPositionStep,
    PIXEL_SIZE / 2 + part.position * adjustment.positionStep,
  );
  context.scale(scale, scale);
  context.translate(-PIXEL_SIZE / 2, -PIXEL_SIZE / 2);
  drawPartLayers(canvas, context, avatar, partId);
  context.restore();
}

/**
 * @param {AvatarCanvas} canvas
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {PairedPart} part
 * @param {PairedAdjustment} adjustment
 */
function drawPairedPart(canvas, context, avatar, partId, part, adjustment) {
  for (const direction of /** @type {const} */ ([-1, 1])) {
    const center = getPartCenter(canvas, partId, part.type, direction);
    context.save();
    context.translate(
      center.x + direction * part.spacing * adjustment.spacingStep,
      center.y + part.position * adjustment.positionStep,
    );
    context.rotate(
      direction * ((part.rotation ?? 0) * adjustment.rotationStep),
    );
    const scale = 1 + part.size * adjustment.sizeStep;
    context.scale(scale, scale);
    context.translate(-center.x, -center.y);
    drawPartLayers(canvas, context, avatar, partId, direction);
    context.restore();
  }
}

/**
 * @param {AvatarCanvas} canvas
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {AdjustablePart} part
 * @param {SingleAdjustment} adjustment
 */
function drawSinglePart(canvas, context, avatar, partId, part, adjustment) {
  const center = getPartCenter(canvas, partId, part.type, 0);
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
  drawPartLayers(canvas, context, avatar, partId);
  context.restore();
}

/**
 * @param {AvatarCanvas} canvas
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {SpriteDirection} direction
 */
function getPartCenter(canvas, partId, type, direction) {
  const id = `${partId}/${type}/${direction}`;
  const cached = canvas.centers.get(id);
  if (cached) return cached;

  // Only parts with a sprite for their style are drawn.
  const sprite = /** @type {SpriteStyle} */ (findSpriteStyle(partId, type));
  const context = canvas.bounds;
  context.clearRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
  drawSpriteBoundsLayers(canvas, context, partId, type, sprite);

  const minX = direction > 0 ? PIXEL_SIZE / 2 : 0;
  const maxX = direction < 0 ? PIXEL_SIZE / 2 : PIXEL_SIZE;
  const bounds = getAlphaBounds(context, minX, maxX);
  const center = {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  };
  canvas.centers.set(id, center);
  return center;
}

/**
 * Draws a style's layers untinted, to measure them.
 * @param {AvatarCanvas} canvas
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {SpriteStyle} sprite
 */
export function drawSpriteBoundsLayers(canvas, context, partId, type, sprite) {
  for (const { role } of sprite.layers) {
    for (const { image } of getSpriteLayerImages(canvas, partId, type, role)) {
      context.drawImage(image, 0, 0);
    }
  }
}

/**
 * Draws a part's layers in its colors, without its adjustments.
 * @param {AvatarCanvas} canvas
 * @param {CanvasRenderingContext2D} context
 * @param {AvatarConfiguration} avatar
 * @param {AvatarPartId} partId
 * @param {SpriteDirection} [direction]
 */
export function drawPartLayers(canvas, context, avatar, partId, direction = 0) {
  const part = avatar[partId];
  // Only parts with a sprite for their style are drawn.
  const sprite = /** @type {SpriteStyle} */ (
    findSpriteStyle(partId, part.type)
  );
  for (const { role } of sprite.layers) {
    for (const layer of getSpriteLayerImages(
      canvas,
      partId,
      part.type,
      role,
      direction,
    )) {
      drawTintedLayer(
        canvas.tint,
        context,
        layer.image,
        getLayerColor(avatar, partId, role),
        layer.cropDirection,
      );
    }
  }
}

/**
 * @param {AvatarCanvas} canvas
 * @param {AvatarPartId} partId
 * @param {string} type
 * @param {string} role
 * @param {SpriteDirection} [direction]
 */
function getSpriteLayerImages(canvas, partId, type, role, direction = 0) {
  const part = AVATAR_SPRITE_PARTS[partId];
  /** @type {SpriteDirection[]} */
  const directions = part.splitHorizontally
    ? direction === 0
      ? [-1, 1]
      : [direction]
    : [0];
  return directions.map((imageDirection) => ({
    image: canvas.getSpriteImage({
      partId,
      type,
      role,
      direction: imageDirection,
    }),
    cropDirection: part.splitHorizontally ? 0 : direction,
  }));
}

/**
 * @param {CanvasRenderingContext2D} tintContext
 * @param {CanvasRenderingContext2D} context
 * @param {CanvasImageSource} image
 * @param {string} color
 * @param {SpriteDirection} direction
 */
function drawTintedLayer(tintContext, context, image, color, direction) {
  tintContext.clearRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
  tintContext.globalCompositeOperation = "source-over";
  tintContext.drawImage(image, 0, 0);
  tintContext.globalCompositeOperation = "source-in";
  tintContext.fillStyle = color;
  tintContext.fillRect(0, 0, PIXEL_SIZE, PIXEL_SIZE);
  tintContext.globalCompositeOperation = "source-over";
  context.imageSmoothingEnabled = false;
  const tintCanvas = tintContext.canvas;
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
