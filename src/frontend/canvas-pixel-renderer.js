const buffer = document.createElement("canvas");

/**
 * @param {CanvasRenderingContext2D} context
 * @param {number} sourceSize
 * @param {(context: CanvasRenderingContext2D) => void} draw
 */
export function drawPixelated(context, sourceSize, draw) {
  buffer.width = sourceSize;
  buffer.height = sourceSize;
  // The buffer is drawn only in 2D, so it always has a 2D context.
  const bufferContext = /** @type {CanvasRenderingContext2D} */ (
    buffer.getContext("2d")
  );

  draw(bufferContext);

  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  context.save();
  context.imageSmoothingEnabled = false;
  context.drawImage(buffer, 0, 0, context.canvas.width, context.canvas.height);
  context.restore();
}
