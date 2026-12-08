/**
 * @typedef {import('../shared/avatar.js').AvatarPartId} AvatarPartId
 * @typedef {"details" | "skin" | "contour" | "color" | "sclera" | "iris" | "tongue" | "teeth" | "background" | "foreground"} SpriteLayerRole
 */

/**
 * A layer names the source layer it is exported from, or none to export the
 * style itself.
 * @template {SpriteLayerRole} [Role=SpriteLayerRole]
 * @typedef {Readonly<{ role: Role, layer?: string }>} SpriteLayer
 */

/**
 * @template {SpriteLayer[]} [Layers=SpriteLayer[]]
 * @typedef {Readonly<{ source: string, direct?: true, layers: Readonly<Layers> }>} SpriteStyle
 */

/**
 * Only the "none" style draws nothing.
 * @template {string} Style
 * @template Sprite
 * @typedef {{
 *   category: string,
 *   splitHorizontally?: true,
 *   styles: { [S in Style]: S extends "none" ? undefined : Sprite },
 * }} SpritePart
 */

/**
 * The layer combinations each part's styles are drawn from.
 * @typedef {[SpriteLayer<"details">]} DetailsLayers
 * @typedef {[SpriteLayer<"skin">, SpriteLayer<"contour">]} SkinLayers
 * @typedef {[SpriteLayer<"sclera">, SpriteLayer<"iris">, SpriteLayer<"contour">]} EyeLayers
 * @typedef {[SpriteLayer<"background">, SpriteLayer<"foreground">]} HairLayers
 * @typedef {(
 *   | [SpriteLayer<"tongue">, SpriteLayer<"contour">]
 *   | [SpriteLayer<"teeth">, SpriteLayer<"contour">]
 *   | [SpriteLayer<"color">, SpriteLayer<"contour">]
 *   | [SpriteLayer<"teeth">, SpriteLayer<"details">]
 * )} MouthLayers
 * @typedef {{
 *   torso: SkinLayers,
 *   clothes: [SpriteLayer<"color">, SpriteLayer<"contour">],
 *   face: SkinLayers,
 *   eyes: DetailsLayers | EyeLayers,
 *   eyebrows: DetailsLayers,
 *   nose: DetailsLayers,
 *   mouth: DetailsLayers | MouthLayers,
 *   ears: SkinLayers,
 *   hair: DetailsLayers | HairLayers,
 *   facialHair: DetailsLayers | HairLayers,
 * }} PartLayers
 * @typedef {{
 *   [Part in AvatarPartId]: SpritePart<
 *     (typeof import('../shared/avatar.js').AVATAR_TYPES)[Part][number],
 *     SpriteStyle<PartLayers[Part]>
 *   >
 * }} SpriteParts
 * @typedef {{ positionStep: number, rotationStep: number, sizeStep: number }} StepSizes
 * @typedef {StepSizes & { paired?: undefined, preserveSourcePosition?: undefined, horizontalPositionStep?: number }} SingleAdjustment
 * @typedef {StepSizes & { paired: true, preserveSourcePosition?: undefined, spacingStep: number }} PairedAdjustment
 * @typedef {StepSizes & { paired?: undefined, preserveSourcePosition: true, horizontalPositionStep: number }} SourcePositionedAdjustment
 * @typedef {SingleAdjustment | PairedAdjustment | SourcePositionedAdjustment} PartAdjustment
 * @typedef {{
 *   torso: SingleAdjustment,
 *   clothes: SingleAdjustment,
 *   face: SingleAdjustment,
 *   eyes: PairedAdjustment,
 *   eyebrows: PairedAdjustment,
 *   nose: SingleAdjustment,
 *   mouth: SingleAdjustment,
 *   ears: PairedAdjustment,
 *   hair: SingleAdjustment,
 *   facialHair: SourcePositionedAdjustment,
 * }} PartAdjustments
 */

/**
 * @param {string} source
 * @returns {SpriteStyle<DetailsLayers>}
 */
const singleLayer = (source) => ({ source, layers: [{ role: "details" }] });

export const AVATAR_SPRITE_SIZE = 128;

/** @type {SpriteParts} */
export const AVATAR_SPRITE_PARTS = {
  torso: {
    category: "Torso",
    styles: {
      torso: {
        source: "Torso",
        direct: true,
        layers: [
          { role: "skin", layer: "Skin" },
          { role: "contour", layer: "Contour" },
        ],
      },
    },
  },
  clothes: {
    category: "Clothes",
    styles: {
      shirt: {
        source: "Clothes",
        direct: true,
        layers: [
          { role: "color", layer: "Color" },
          { role: "contour", layer: "Contour" },
        ],
      },
    },
  },
  face: {
    category: "Heads",
    styles: {
      round: layeredHead("Round"),
      oval: layeredHead("Oval"),
      diamond: layeredHead("Diamond"),
      square: layeredHead("Square"),
      pear: layeredHead("Pear"),
      wide: layeredHead("Wide"),
      angular: layeredHead("Angular"),
      triangle: layeredHead("Triangle"),
      gaunt: layeredHead("Gaunt", "Gaunt"),
    },
  },
  eyes: {
    category: "Eyes",
    splitHorizontally: true,
    styles: {
      beady: singleLayer("Beans"),
      lines: singleLayer("Lines"),
      happy: singleLayer("Happy"),
      squint: singleLayer("Squint"),
      hypnotic: singleLayer("Hipnotic"),
      sleepy: layeredEyes("Sleepy"),
      sparkle: layeredEyes("Sparkle"),
      round: layeredEyes("Round"),
      lashes: layeredEyes("Lashes", "Irish color"),
    },
  },
  eyebrows: {
    category: "Eye brows",
    splitHorizontally: true,
    styles: {
      none: undefined,
      soft: singleLayer("Soft"),
      straight: singleLayer("Straight"),
      hairy: singleLayer("Hairy"),
      thick: singleLayer("Thick"),
      slanted: singleLayer("Slanted"),
    },
  },
  nose: {
    category: "Noses",
    styles: {
      none: undefined,
      l: singleLayer("L"),
      c: singleLayer("C"),
      d: singleLayer("d"),
      v: singleLayer("v"),
      holes: singleLayer("Holes"),
      big: singleLayer("Big"),
      u: singleLayer("U"),
      thick: singleLayer("Thick"),
      pig: singleLayer("Pig"),
    },
  },
  mouth: {
    category: "Mouths",
    styles: {
      happy: singleLayer("Happy"),
      smile: {
        source: "Smile",
        layers: [
          { role: "tongue", layer: "Tongue" },
          { role: "contour", layer: "Contour" },
        ],
      },
      straight: singleLayer("Straight"),
      kiss: singleLayer("Kiss"),
      kawai: singleLayer("Kawai"),
      skull: singleLayer("Skull"),
      frontTooth: {
        source: "Front Tooth",
        layers: [
          { role: "teeth", layer: "Teeth" },
          { role: "contour", layer: "Contour" },
        ],
      },
      teeth: {
        source: "Teeth",
        layers: [
          { role: "teeth", layer: "Teeth" },
          { role: "contour", layer: "Contour" },
        ],
      },
      sad: singleLayer("Sad"),
      openMouth: singleLayer("Open mouth"),
      lips: {
        source: "Lips",
        layers: [
          { role: "color", layer: "Color" },
          { role: "contour", layer: "Contour" },
        ],
      },
      angry: {
        source: "Angry",
        layers: [
          { role: "teeth", layer: "Teeth" },
          { role: "details", layer: "Angry" },
        ],
      },
    },
  },
  ears: {
    category: "Ears",
    styles: {
      none: undefined,
      small: layeredSkin("small"),
      big: layeredSkin("Big"),
      pointy: layeredSkin("Pointy"),
      wide: layeredSkin("Wide"),
    },
  },
  hair: {
    category: "Hair",
    styles: {
      none: undefined,
      shortCurly: layeredHair("Short Curly"),
      old: singleLayer("Old"),
      shortHigh: singleLayer("Short high"),
      shortClassic: layeredHair("Short Classic", "Foreground"),
      nerd: singleLayer("Nerd"),
      long1: layeredHair("Long 1"),
      long2: layeredHair("Long 2"),
      medi: layeredHair("Medi"),
      buzz: singleLayer("Buzz"),
    },
  },
  facialHair: {
    category: "Facial Hair",
    styles: {
      none: undefined,
      pencil: singleLayer("Pencil"),
      neckbeard: singleLayer("Neckbeard"),
      sideburns: singleLayer("Sideburns"),
      beard: layeredHair("Beard"),
      beardCurly: layeredHair("Beard Curly"),
      moustache: singleLayer("Moutache"),
      dali: singleLayer("Dali"),
      goatee: layeredHair("Goatee"),
      kungFu: singleLayer("Kung fu"),
    },
  },
};

export const COLORABLE_EYE_TYPES = ["round", "lashes", "sparkle", "sleepy"];

/** @type {PartAdjustments} */
export const PART_ADJUSTMENTS = {
  torso: { positionStep: 0, rotationStep: 0, sizeStep: 0 },
  clothes: { positionStep: 0, rotationStep: 0, sizeStep: 0 },
  face: {
    positionStep: 3,
    horizontalPositionStep: 3,
    rotationStep: Math.PI / 36,
    sizeStep: 0.055,
  },
  eyes: {
    paired: true,
    positionStep: 3,
    spacingStep: 4,
    rotationStep: Math.PI / 36,
    sizeStep: 0.12,
  },
  eyebrows: {
    paired: true,
    positionStep: 3,
    spacingStep: 4,
    rotationStep: 0,
    sizeStep: 0.1,
  },
  nose: {
    positionStep: 3,
    horizontalPositionStep: 3,
    rotationStep: 0,
    sizeStep: 0.12,
  },
  mouth: {
    positionStep: 3,
    horizontalPositionStep: 3,
    rotationStep: 0,
    sizeStep: 0.12,
  },
  ears: {
    paired: true,
    positionStep: 3,
    spacingStep: 4,
    rotationStep: 0,
    sizeStep: 0.1,
  },
  hair: { positionStep: 3, rotationStep: 0, sizeStep: 0.08 },
  facialHair: {
    preserveSourcePosition: true,
    positionStep: 3,
    horizontalPositionStep: 3,
    rotationStep: 0,
    sizeStep: 0.1,
  },
};

/** @param {AvatarPartId} partId */
export function getAvatarSpriteTypes(partId) {
  return Object.keys(AVATAR_SPRITE_PARTS[partId].styles);
}

/**
 * The sprite a part's style draws; none for a style that draws nothing.
 * @param {AvatarPartId} partId
 * @param {string} type
 * @returns {SpriteStyle | undefined}
 */
export function findSpriteStyle(partId, type) {
  /** @type {Partial<Record<string, SpriteStyle>>} */
  const styles = AVATAR_SPRITE_PARTS[partId].styles;
  return styles[type];
}

/**
 * @param {string} source
 * @param {string} [contour]
 * @returns {SpriteStyle<SkinLayers>}
 */
function layeredHead(source, contour = "Contour") {
  return {
    source,
    layers: [
      { role: "skin", layer: "Skin" },
      { role: "contour", layer: contour },
    ],
  };
}

/**
 * @param {string} source
 * @param {string} [iris]
 * @returns {SpriteStyle<EyeLayers>}
 */
function layeredEyes(source, iris = "Iris") {
  return {
    source,
    layers: [
      { role: "sclera", layer: "Sclera" },
      { role: "iris", layer: iris },
      { role: "contour", layer: "Contour" },
    ],
  };
}

/**
 * @param {string} source
 * @returns {SpriteStyle<SkinLayers>}
 */
function layeredSkin(source) {
  return {
    source,
    layers: [
      { role: "skin", layer: "Skin" },
      { role: "contour", layer: "Contour" },
    ],
  };
}

/**
 * @param {string} source
 * @param {string} [foreground]
 * @returns {SpriteStyle<HairLayers>}
 */
function layeredHair(source, foreground = "Foregound") {
  return {
    source,
    layers: [
      { role: "background", layer: "Background" },
      { role: "foreground", layer: foreground },
    ],
  };
}
