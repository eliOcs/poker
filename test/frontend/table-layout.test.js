import { fixture, expect, html } from "@open-wc/testing";
import "../../src/frontend/table-layout.js";

describe("phg-table-layout", () => {
  const OriginalResizeObserver = globalThis.ResizeObserver;
  let observers;

  // Background test pages skip the rendering updates that deliver
  // resize observations, so the test delivers each size itself.
  beforeEach(() => {
    observers = [];
    globalThis.ResizeObserver = class {
      constructor(callback) {
        this.callback = callback;
        observers.push(this);
      }
      observe() {}
      disconnect() {}
    };
  });

  afterEach(() => {
    globalThis.ResizeObserver = OriginalResizeObserver;
  });

  /** @param {number} width @param {number} height */
  async function layOut(width, height) {
    const stage = await fixture(html`<phg-table-layout></phg-table-layout>`);
    observers.at(-1).callback([{ contentRect: { width, height } }]);
    return {
      layout: stage.dataset.layout,
      height: stage.style.getPropertyValue("--table-height"),
      scale: Number(stage.style.getPropertyValue("--table-scale")),
    };
  }

  for (const [stage, width, height, expected] of [
    [
      "a wide stage in landscape at its standard height",
      1000,
      500,
      { layout: "landscape", height: "400px", scale: 1.136 },
    ],
    [
      "a portrait stage with felt extended to fill it",
      400,
      800,
      { layout: "portrait", height: "856px", scale: 0.909 },
    ],
    [
      "a very tall portrait stage with felt extended only to the height cap",
      400,
      1200,
      { layout: "portrait", height: "1131px", scale: 0.909 },
    ],
  ]) {
    it(`lays out ${stage}`, async () => {
      const laidOut = await layOut(width, height);

      expect(laidOut.layout).to.equal(expected.layout);
      expect(laidOut.height).to.equal(expected.height);
      expect(laidOut.scale).to.be.closeTo(expected.scale, 0.001);
    });
  }
});
