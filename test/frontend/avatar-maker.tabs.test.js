import { expect, fixture, html } from "@open-wc/testing";
import "../../src/frontend/avatar-maker.js";
import { loadAllAvatarSprites } from "../../src/frontend/avatar-sprite-loader.js";

describe("avatar maker tabs", () => {
  before(() => loadAllAvatarSprites());

  for (const [start, key, end] of [
    ["face", "ArrowRight", "eyes"],
    ["face", "ArrowLeft", "clothes"],
    ["face", "End", "clothes"],
    ["eyes", "Home", "face"],
  ]) {
    it(`moves from the ${start} tab to the ${end} tab with ${key}`, async () => {
      const maker = await fixture(html`<phg-avatar-maker></phg-avatar-maker>`);
      const startTab = maker.querySelector(`#avatar-tab-${start}`);
      startTab.click();
      await maker.updateComplete;
      startTab.focus();

      startTab.dispatchEvent(new KeyboardEvent("keydown", { key }));
      await maker.updateComplete;

      const tab = maker.querySelector(`#avatar-tab-${end}`);
      expect(tab.getAttribute("aria-selected")).to.equal("true");
      expect(document.activeElement).to.equal(tab);
    });
  }
});
