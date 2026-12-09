import { expect } from "@open-wc/testing";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import {
  AVATAR_SPRITE_PARTS,
  AVATAR_SPRITE_SIZE,
  PART_ADJUSTMENTS,
} from "../../src/frontend/avatar-sprite-data.js";
import { loadAllAvatarSprites } from "../../src/frontend/avatar-sprite-loader.js";
import { drawSpritePart } from "../../src/frontend/avatar-sprites.js";
import { getAlphaMask } from "./avatar-maker-test-helpers.js";

const HALF = AVATAR_SPRITE_SIZE / 2;

describe("avatar sprites", () => {
  before(() => loadAllAvatarSprites());

  it("draw every style visibly, on both sides of paired parts", () => {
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
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = AVATAR_SPRITE_SIZE;
        const context = canvas.getContext("2d");
        const avatar = {
          ...DEFAULT_AVATAR,
          [partId]: { ...DEFAULT_AVATAR[partId], type },
        };
        drawSpritePart(context, avatar, partId);
        const mask = getAlphaMask(context);
        for (const [side, minX, maxX] of sides) {
          const visible = mask.some((opaque, pixel) => {
            const x = pixel % AVATAR_SPRITE_SIZE;
            return opaque && x >= minX && x < maxX;
          });
          if (!visible) blank.push(`${partId}/${type} ${side}`);
        }
      }
    }

    expect(blank).to.deep.equal([]);
  });
});
