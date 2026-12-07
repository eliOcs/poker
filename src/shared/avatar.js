export const AVATAR_SCHEMA_VERSION = 1;

/**
 * @typedef {typeof DEFAULT_AVATAR} AvatarConfiguration
 * @typedef {keyof typeof AVATAR_TYPES} AvatarPartId
 */

export const SKIN_COLORS = /** @type {const} */ ([
  "#f2c9a5",
  "#dda578",
  "#c98255",
  "#a7613f",
  "#78452f",
  "#4b2d25",
]);
export const EYE_COLORS = /** @type {const} */ ([
  "#573b2e",
  "#a27342",
  "#3e7058",
  "#39758c",
  "#777781",
]);
export const HAIR_COLORS = /** @type {const} */ ([
  "#e3bc65",
  "#8d5a36",
  "#4a3028",
  "#211e25",
  "#77747b",
  "#b54835",
]);
export const CLOTHES_COLORS = /** @type {const} */ ([
  "#314c88",
  "#39758c",
  "#3e7058",
  "#b54835",
  "#8d5a36",
  "#77747b",
]);
export const BACKGROUND_COLORS = /** @type {const} */ ([
  "#cc6666",
  "#de935f",
  "#f0c674",
  "#b5bd68",
  "#8abeb7",
  "#81a2be",
  "#b294bb",
]);

export const AVATAR_TYPES = /** @type {const} */ ({
  torso: ["torso"],
  clothes: ["shirt"],
  face: [
    "round",
    "oval",
    "diamond",
    "square",
    "pear",
    "wide",
    "angular",
    "triangle",
    "gaunt",
  ],
  eyes: [
    "beady",
    "lines",
    "happy",
    "squint",
    "hypnotic",
    "sleepy",
    "sparkle",
    "round",
    "lashes",
  ],
  eyebrows: ["none", "soft", "straight", "hairy", "thick", "slanted"],
  nose: ["none", "l", "c", "d", "v", "holes", "big", "u", "thick", "pig"],
  mouth: [
    "happy",
    "smile",
    "straight",
    "kiss",
    "kawai",
    "skull",
    "frontTooth",
    "teeth",
    "sad",
    "openMouth",
    "lips",
    "angry",
  ],
  ears: ["none", "small", "big", "pointy", "wide"],
  hair: [
    "none",
    "shortCurly",
    "old",
    "shortHigh",
    "shortClassic",
    "nerd",
    "long1",
    "long2",
    "medi",
    "buzz",
  ],
  facialHair: [
    "none",
    "pencil",
    "neckbeard",
    "sideburns",
    "beard",
    "beardCurly",
    "moustache",
    "dali",
    "goatee",
    "kungFu",
  ],
});

export const DEFAULT_AVATAR = {
  schemaVersion: AVATAR_SCHEMA_VERSION,
  background: { color: "#cc6666" },
  torso: { type: "torso", position: 0, size: 0 },
  clothes: { type: "shirt", position: 0, size: 0, color: "#314c88" },
  face: {
    type: "oval",
    position: 0,
    horizontalPosition: 0,
    size: 0,
    rotation: 0,
    color: "#c98255",
  },
  eyes: {
    type: "round",
    position: 0,
    spacing: 0,
    rotation: 0,
    size: 0,
    color: "#39758c",
  },
  eyebrows: {
    type: "soft",
    position: 0,
    spacing: 0,
    size: 0,
    color: "#4a3028",
  },
  nose: { type: "c", position: 0, horizontalPosition: 0, size: 0 },
  mouth: { type: "happy", position: 0, horizontalPosition: 0, size: 0 },
  ears: { type: "small", position: 0, spacing: 0, size: 0 },
  hair: { type: "shortClassic", position: 0, size: 0, color: "#4a3028" },
  facialHair: {
    type: "none",
    position: 0,
    horizontalPosition: 0,
    size: 0,
    color: "#4a3028",
  },
};
