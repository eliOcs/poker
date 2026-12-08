import {
  AVATAR_TYPES,
  BACKGROUND_COLORS,
  CLOTHES_COLORS,
  DEFAULT_AVATAR,
  EYE_COLORS,
  HAIR_COLORS,
  SKIN_COLORS,
} from "../shared/avatar.js";

export { BACKGROUND_COLORS, DEFAULT_AVATAR };

export const PART_COLORS = {
  face: SKIN_COLORS,
  eyes: EYE_COLORS,
  eyebrows: HAIR_COLORS,
  hair: HAIR_COLORS,
  facialHair: HAIR_COLORS,
  clothes: CLOTHES_COLORS,
};

/**
 * @param {import('../shared/avatar.js').AvatarPartId} partId
 * @returns {partId is keyof typeof PART_COLORS}
 */
export function hasColorPalette(partId) {
  return Object.hasOwn(PART_COLORS, partId);
}

/**
 * @typedef {import('zod').output<typeof import('../backend/avatar.js').Avatar>} Avatar
 * @typedef {import('../shared/avatar.js').AvatarPartId} AvatarPartId
 * @typedef {Exclude<AvatarPartId, "torso">} EditorPartId
 * @typedef {Avatar["face"]["position"]} AdjustmentStep
 * @typedef {"position" | "horizontalPosition" | "spacing" | "rotation" | "size"} AdjustmentKey
 * @typedef {{ type: string, color?: string } & Partial<Record<AdjustmentKey, AdjustmentStep>>} EditablePart
 * @typedef {{
 *   [Part in EditorPartId | "background"]: Avatar[Part] extends { color: string } ? Part : never
 * }[EditorPartId | "background"]} ColoredPartId
 */

/**
 * The adjustments a player may change on a part: those the schema lets range
 * over every step, not the ones it fixes.
 * @template {EditorPartId} Part
 * @typedef {Extract<{
 *   [Key in keyof Avatar[Part]]: [AdjustmentStep] extends [Avatar[Part][Key]] ? Key : never
 * }[keyof Avatar[Part]], AdjustmentKey>} PartAdjustmentKey
 */

/**
 * @typedef {{ [Part in EditorPartId]: { partId: Part, adjustment: Adjustment<PartAdjustmentKey<Part>> } }[EditorPartId]} AdjustmentControl
 * @typedef {{ [Part in EditorPartId]: { partId: Part, type: Avatar[Part]["type"] } }[EditorPartId]} StyleChoice
 * @typedef {{ [Part in ColoredPartId]: { partId: Part, color: Avatar[Part]["color"] } }[ColoredPartId]} ColorChoice
 */

/**
 * @template {AdjustmentKey} [Key=AdjustmentKey]
 * @typedef {{ key: Key, label: string, low: string, high: string }} Adjustment
 */

/** @type {Adjustment<"position">} */
const POSITION = {
  key: "position",
  label: "Position",
  low: "Move up",
  high: "Move down",
};
/** @type {Adjustment<"horizontalPosition">} */
const HORIZONTAL_POSITION = {
  key: "horizontalPosition",
  label: "Horizontal position",
  low: "Move left",
  high: "Move right",
};
/** @type {Adjustment<"spacing">} */
const SPACING = {
  key: "spacing",
  label: "Spacing",
  low: "Move closer",
  high: "Move apart",
};
/** @type {Adjustment<"size">} */
const SIZE = { key: "size", label: "Size", low: "Smaller", high: "Bigger" };

/** @type {{ [Part in ColoredPartId]: readonly Avatar[Part]["color"][] }} */
const COLOR_PALETTES = { ...PART_COLORS, background: BACKGROUND_COLORS };

/** @type {AdjustmentStep[]} */
export const ADJUSTMENT_STEPS = [-2, -1, 0, 1, 2];
/** @type {AdjustmentStep[]} */
export const RANDOM_ADJUSTMENT_STEPS = [-1, 0, 1];

// The backend's avatar tests parse DEFAULT_AVATAR with the Avatar schema.
export const DEFAULT_EDITOR_AVATAR = /** @type {Avatar} */ (DEFAULT_AVATAR);

/** @type {{ [Part in EditorPartId]: Adjustment<PartAdjustmentKey<Part>>[] }} */
export const ADJUSTMENTS = {
  face: [
    POSITION,
    HORIZONTAL_POSITION,
    SIZE,
    {
      key: "rotation",
      label: "Rotation",
      low: "Rotate anticlockwise",
      high: "Rotate clockwise",
    },
  ],
  eyes: [
    POSITION,
    SPACING,
    {
      key: "rotation",
      label: "Rotation",
      low: "Rotate outward",
      high: "Rotate inward",
    },
    SIZE,
  ],
  eyebrows: [POSITION, SPACING, { ...SIZE, low: "Thinner", high: "Thicker" }],
  nose: [POSITION, HORIZONTAL_POSITION, SIZE],
  mouth: [POSITION, HORIZONTAL_POSITION, SIZE],
  ears: [POSITION, SPACING, SIZE],
  hair: [POSITION, SIZE],
  facialHair: [POSITION, HORIZONTAL_POSITION, SIZE],
  clothes: [],
};

/**
 * @param {EditorPartId} partId
 * @returns {AdjustmentControl[]}
 */
export function getAdjustmentControls(partId) {
  return ADJUSTMENTS[partId].map(
    // ADJUSTMENTS lists for each part only keys its configuration has.
    (adjustment) => /** @type {AdjustmentControl} */ ({ partId, adjustment }),
  );
}

/**
 * @param {EditorPartId} partId
 * @returns {StyleChoice[]}
 */
export function getStyleChoices(partId) {
  return AVATAR_TYPES[partId].map(
    // AVATAR_TYPES lists the styles the schema allows for each part.
    (type) => /** @type {StyleChoice} */ ({ partId, type }),
  );
}

/**
 * @param {ColoredPartId} partId
 * @returns {ColorChoice[]}
 */
export function getColorChoices(partId) {
  return COLOR_PALETTES[partId].map(
    // COLOR_PALETTES holds for each part only colors its schema allows.
    (color) => /** @type {ColorChoice} */ ({ partId, color }),
  );
}

/**
 * @param {Avatar} avatar
 * @param {AdjustmentControl} control
 */
export function getAdjustmentValue(avatar, { partId, adjustment }) {
  /** @type {EditablePart} */
  const part = avatar[partId];
  // An adjustment control names a key its part's configuration has.
  return /** @type {AdjustmentStep} */ (part[adjustment.key]);
}

/**
 * @param {AdjustmentStep} value
 * @param {-1 | 1} direction
 * @returns {AdjustmentStep}
 */
export function stepAdjustment(value, direction) {
  // Clamped to the schema's range.
  return /** @type {AdjustmentStep} */ (
    Math.min(2, Math.max(-2, value + direction))
  );
}
