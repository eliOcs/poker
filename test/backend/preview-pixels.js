import { createCanvas, loadImage } from "@napi-rs/canvas";

/**
 * The pixels of a PNG the server drew.
 * @param {Buffer} png
 */
export async function readPixels(png) {
  const image = await loadImage(png);
  const context = createCanvas(image.width, image.height).getContext("2d");
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height);
}

/**
 * How many pixels have exactly this color, within rows top to bottom.
 * @param {ImageData} pixels
 * @param {string} hex
 * @param {{ top?: number, bottom?: number }} [rows]
 */
export function countColor(
  { data, width, height },
  hex,
  { top = 0, bottom = height } = {},
) {
  const [red, green, blue] = [1, 3, 5].map((start) =>
    Number.parseInt(hex.slice(start, start + 2), 16),
  );
  let count = 0;
  for (let index = top * width * 4; index < bottom * width * 4; index += 4) {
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
