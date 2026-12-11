import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import {
  getAvatarSpriteReferences,
  getSpriteId,
  getSpritePath,
} from "../../src/shared/avatar-sprite-files.js";

describe("avatar sprite files", () => {
  it("names a sprite after its part, style, layer and side", () => {
    assert.equal(
      getSpritePath({
        partId: "facialHair",
        type: "beard",
        role: "background",
        direction: -1,
      }),
      "/assets/avatar/facial-hair/beard-background-left.png",
    );
  });

  it("lists every sprite an avatar is drawn from, each its own file", () => {
    const sprites = getAvatarSpriteReferences(DEFAULT_AVATAR);

    assert.ok(sprites.some((sprite) => sprite.direction === 1));
    assert.ok(sprites.some((sprite) => sprite.direction === 0));
    assert.equal(new Set(sprites.map(getSpriteId)).size, sprites.length);
    assert.deepEqual(
      sprites.filter(
        (sprite) => !existsSync(`src/frontend${getSpritePath(sprite)}`),
      ),
      [],
    );
  });

  it("draws no sprite for a style that shows nothing", () => {
    assert.ok(
      getAvatarSpriteReferences(DEFAULT_AVATAR).every(
        (sprite) => sprite.partId !== "facialHair",
      ),
    );
  });
});
