import { expect, fixture, html, oneEvent, waitUntil } from "@open-wc/testing";
import "../../src/frontend/avatar-maker.js";

const alertText = (maker) =>
  maker.querySelector('[role="alert"]')?.textContent.trim();

describe("avatar maker style loading", () => {
  const RealImage = window.Image;
  let offline;

  beforeEach(() => {
    offline = true;
    window.Image = class extends RealImage {
      set src(value) {
        if (offline) {
          queueMicrotask(() => this.dispatchEvent(new Event("error")));
        } else {
          super.src = value;
        }
      }
    };
  });

  afterEach(() => {
    window.Image = RealImage;
  });

  it("can be cancelled while its styles fail to load", async () => {
    const maker = await fixture(html`<phg-avatar-maker></phg-avatar-maker>`);
    await waitUntil(() => alertText(maker), "reports the failure");
    const cancelled = oneEvent(maker, "avatar-cancel");

    [...maker.querySelectorAll("button")]
      .find((button) => button.textContent.trim() === "Cancel")
      .click();

    await cancelled;
  });

  it("offers a retry when its styles fail to load, then shows them", async () => {
    const maker = await fixture(html`<phg-avatar-maker></phg-avatar-maker>`);
    await waitUntil(() => alertText(maker), "reports the failure");
    expect(alertText(maker)).to.equal("Unable to load avatar styles.");

    offline = false;
    [...maker.querySelectorAll("button")]
      .find((button) => button.textContent.trim() === "Retry")
      .click();

    await waitUntil(
      () =>
        [...maker.querySelectorAll("button")].some(
          (button) => button.textContent.trim() === "Oval",
        ),
      "shows the face styles",
    );
    const faceChoices = [...maker.querySelectorAll("button[aria-pressed]")]
      .map((button) => [button.textContent.trim(), button.ariaPressed])
      .filter(([label]) => label);

    expect(faceChoices).to.deep.equal([
      ["Round", "false"],
      ["Oval", "true"],
      ["Diamond", "false"],
      ["Square", "false"],
      ["Pear", "false"],
      ["Wide", "false"],
      ["Angular", "false"],
      ["Triangle", "false"],
      ["Gaunt", "false"],
    ]);
  });
});
