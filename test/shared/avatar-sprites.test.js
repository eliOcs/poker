import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import {
  AVATAR_SPRITE_PARTS,
  AVATAR_SPRITE_SIZE,
  PART_ADJUSTMENTS,
} from "../../src/shared/avatar-sprite-data.js";
import {
  getAvatarSpriteReferences,
  getSpriteId,
  getSpritePath,
} from "../../src/shared/avatar-sprite-files.js";
import {
  createAvatarCanvas,
  drawSpriteAvatar,
  drawSpritePart,
  getAlphaBounds,
} from "../../src/shared/avatar-sprites.js";

const HALF = AVATAR_SPRITE_SIZE / 2;
const GREEN = "#00ff00";
const images = new Map();
const avatarCanvas = createAvatarCanvas(createSquare, (sprite) =>
  images.get(getSpriteId(sprite)),
);

function createSquare() {
  return createCanvas(AVATAR_SPRITE_SIZE, AVATAR_SPRITE_SIZE).getContext("2d");
}

/** Loads the sprites an avatar is drawn from, as the server does. */
async function loadSprites(avatar) {
  for (const sprite of getAvatarSpriteReferences(avatar)) {
    images.set(
      getSpriteId(sprite),
      await loadImage(`src/frontend${getSpritePath(sprite)}`),
    );
  }
}

/** Counts the pixels of the drawn avatar where its mouth is green. */
async function countGreenMouthPixels(facialHairType) {
  const avatar = {
    ...DEFAULT_AVATAR,
    facialHair: {
      ...DEFAULT_AVATAR.facialHair,
      type: facialHairType,
      color: GREEN,
    },
  };
  await loadSprites(avatar);
  const whole = createSquare();
  const mouth = createSquare();
  drawSpriteAvatar(avatarCanvas, whole, avatar);
  drawSpritePart(avatarCanvas, mouth, avatar, "mouth");
  const pixels = whole.getImageData(
    0,
    0,
    AVATAR_SPRITE_SIZE,
    AVATAR_SPRITE_SIZE,
  ).data;
  const mouthAlpha = mouth.getImageData(
    0,
    0,
    AVATAR_SPRITE_SIZE,
    AVATAR_SPRITE_SIZE,
  ).data;
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const green =
      pixels[index] === 0 &&
      pixels[index + 1] === 255 &&
      pixels[index + 2] === 0;
    if (mouthAlpha[index + 3] > 0 && green) count += 1;
  }
  return count;
}

describe("avatar sprites", () => {
  it("draw every style visibly, on both sides of paired parts", async () => {
    const blank = [];
    for (const [partId, part] of Object.entries(AVATAR_SPRITE_PARTS)) {
      const sides = PART_ADJUSTMENTS[partId].paired
        ? [
            ["left", 0, HALF],
            ["right", HALF, AVATAR_SPRITE_SIZE],
          ]
        : [["whole", 0, AVATAR_SPRITE_SIZE]];
      for (const [type, sprite] of Object.entries(part.styles)) {
        if (!sprite) continue;
        const avatar = {
          ...DEFAULT_AVATAR,
          [partId]: { ...DEFAULT_AVATAR[partId], type },
        };
        await loadSprites(avatar);
        const context = createSquare();
        drawSpritePart(avatarCanvas, context, avatar, partId);
        for (const [side, minX, maxX] of sides) {
          if (getAlphaBounds(context, minX, maxX).width <= 0) {
            blank.push(`${partId}/${type} ${side}`);
          }
        }
      }
    }

    assert.deepEqual(blank, []);
  });

  it("draws a whole avatar over its background", async () => {
    await loadSprites(DEFAULT_AVATAR);
    const context = createSquare();

    drawSpriteAvatar(avatarCanvas, context, DEFAULT_AVATAR);

    assert.deepEqual(
      [...context.getImageData(0, 0, 1, 1).data],
      [0xcc, 0x66, 0x66, 255],
    );
  });

  it("draws a full beard behind the mouth and a moustache over it", async () => {
    assert.equal(await countGreenMouthPixels("beard"), 0);
    assert.ok((await countGreenMouthPixels("moustache")) > 0);
  });
});
