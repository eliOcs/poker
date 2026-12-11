import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { DEFAULT_AVATAR } from "../../src/shared/avatar.js";
import {
  PREVIEW_HEIGHT,
  PREVIEW_WIDTH,
  renderProfilePreviewImage,
} from "../../src/backend/profile-preview-image.js";

const PROFILE = {
  id: "alice",
  name: "Alice",
  joinedAt: "2026-03-04T10:00:00.000Z",
  totalHands: 1234,
  totalNetWinnings: 52000,
  recentGames: [{}, {}],
};

/** @param {Buffer} png */
async function readPixels(png) {
  const image = await loadImage(png);
  const context = createCanvas(image.width, image.height).getContext("2d");
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height);
}

/**
 * @param {ImageData} pixels
 * @param {string} hex
 */
function countColor({ data }, hex) {
  const [red, green, blue] = [1, 3, 5].map((start) =>
    Number.parseInt(hex.slice(start, start + 2), 16),
  );
  let count = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (
      data[index] === red &&
      data[index + 1] === green &&
      data[index + 2] === blue
    ) {
      count += 1;
    }
  }
  return count;
}

/**
 * The height of the name's text, in pixels.
 * @param {ImageData} pixels
 */
function measureNameHeight({ data, width }) {
  const rows = [];
  for (let y = 220; y < 300; y += 1) {
    for (let x = 650; x < width; x += 1) {
      if (data[(y * width + x) * 4] === 255) {
        rows.push(y);
        break;
      }
    }
  }
  return rows.length;
}

describe("profile preview image", () => {
  it("draws a large picture with the player's avatar, or a person without one", async () => {
    const pixels = await readPixels(
      await renderProfilePreviewImage(PROFILE, DEFAULT_AVATAR),
    );
    const withoutAvatar = await readPixels(
      await renderProfilePreviewImage(PROFILE),
    );

    assert.deepEqual(
      [pixels.width, pixels.height],
      [PREVIEW_WIDTH, PREVIEW_HEIGHT],
    );
    assert.ok(countColor(pixels, DEFAULT_AVATAR.background.color) > 10_000);
    assert.equal(countColor(withoutAvatar, DEFAULT_AVATAR.background.color), 0);
    assert.ok(countColor(withoutAvatar, "#8888aa") > 10_000);
  });

  it("colors the net result green when up, red when down", async () => {
    /** @param {number} totalNetWinnings */
    const render = async (totalNetWinnings) =>
      readPixels(
        await renderProfilePreviewImage(
          { ...PROFILE, totalNetWinnings },
          DEFAULT_AVATAR,
        ),
      );
    const [up, down, even] = await Promise.all([52000, -150, 0].map(render));

    assert.ok(countColor(up, "#33aa55") > 0);
    assert.ok(countColor(down, "#cc3333") > 0);
    assert.equal(countColor(even, "#33aa55") + countColor(even, "#cc3333"), 0);
  });

  it("draws a long name smaller so it fits", async () => {
    const short = await readPixels(await renderProfilePreviewImage(PROFILE));
    const long = await readPixels(
      await renderProfilePreviewImage({
        ...PROFILE,
        name: "Bartholomew the Magnificent",
      }),
    );

    assert.ok(measureNameHeight(long) < measureNameHeight(short));
  });
});
