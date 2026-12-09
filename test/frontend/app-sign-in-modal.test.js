import { fixture, expect, html, waitUntil } from "@open-wc/testing";
import { sendKeys } from "@web/test-runner-commands";
import { OriginalFetch } from "./setup.js";
import { createMockUser } from "./app-test-helpers.js";
import "../../src/frontend/app-sign-in-modal.js";
import "../../src/frontend/app.js";

/**
 * @param {Element} modal
 * @param {string} label
 */
function clickButton(modal, label) {
  [...modal.querySelectorAll("button")]
    .find((button) => button.textContent.trim() === label)
    .click();
}

describe("phg-app-sign-in-modal", () => {
  it("submits sign up when Enter is pressed in the email input", async () => {
    const modal = await fixture(html`
      <phg-app-sign-in-modal
        mode="sign-up"
        prefill-name="Table Captain"
      ></phg-app-sign-in-modal>
    `);
    let request = null;
    modal.addEventListener("request-sign-in", (event) => {
      request = event.detail;
    });

    const emailInput = modal.querySelector("#profile-sign-in-email");
    emailInput.value = "player@example.com";
    emailInput.focus();
    await sendKeys({ press: "Enter" });

    expect(request).to.deep.equal({
      email: "player@example.com",
      name: "Table Captain",
    });
  });

  it("marks an empty sign-in email invalid and focuses it", async () => {
    const modal = await fixture(
      html`<phg-app-sign-in-modal mode="sign-in"></phg-app-sign-in-modal>`,
    );
    const emailInput = modal.querySelector("#profile-sign-in-email");

    modal.querySelector("form").requestSubmit();
    await modal.updateComplete;

    expect(emailInput.getAttribute("aria-invalid")).to.equal("true");
    expect(document.activeElement).to.equal(emailInput);
  });

  it("marks an empty sign-up name invalid and focuses it", async () => {
    const modal = await fixture(
      html`<phg-app-sign-in-modal mode="sign-up"></phg-app-sign-in-modal>`,
    );
    const nameInput = modal.querySelector("#profile-sign-up-name");
    modal.querySelector("#profile-sign-in-email").value = "player@example.com";

    modal.querySelector("form").requestSubmit();
    await modal.updateComplete;

    expect(nameInput.getAttribute("aria-invalid")).to.equal("true");
    expect(document.activeElement).to.equal(nameInput);
  });

  it("marks a sign-up name of only spaces invalid until it is edited", async () => {
    const modal = await fixture(
      html`<phg-app-sign-in-modal mode="sign-up"></phg-app-sign-in-modal>`,
    );
    let requested = false;
    modal.addEventListener("request-sign-in", () => {
      requested = true;
    });
    const nameInput = modal.querySelector("#profile-sign-up-name");
    nameInput.value = "   ";
    modal.querySelector("#profile-sign-in-email").value = "player@example.com";

    modal.querySelector("form").requestSubmit();
    await modal.updateComplete;

    expect(requested).to.equal(false);
    expect(nameInput.getAttribute("aria-invalid")).to.equal("true");
    expect(document.activeElement).to.equal(nameInput);

    nameInput.value = "Alice";
    nameInput.dispatchEvent(new Event("input"));
    await modal.updateComplete;

    expect(nameInput.getAttribute("aria-invalid")).to.equal("false");
  });

  it("clears the invalid email mark once the player types", async () => {
    const modal = await fixture(
      html`<phg-app-sign-in-modal mode="sign-in"></phg-app-sign-in-modal>`,
    );
    const emailInput = modal.querySelector("#profile-sign-in-email");
    modal.querySelector("form").requestSubmit();
    await modal.updateComplete;
    expect(emailInput.getAttribute("aria-invalid")).to.equal("true");

    emailInput.value = "p";
    emailInput.dispatchEvent(new Event("input"));
    await modal.updateComplete;

    expect(emailInput.getAttribute("aria-invalid")).to.equal("false");
  });

  it("closes the app's sign-in modal with Cancel", async () => {
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => createMockUser(),
    });
    history.replaceState({}, "", "/?modal=sign-in");
    try {
      const app = await fixture(html`<phg-app></phg-app>`);
      const dialog = () =>
        app.querySelector('phg-modal dialog[aria-label="Sign in"]');
      await waitUntil(dialog);

      clickButton(dialog(), "Cancel");

      await waitUntil(() => !dialog(), "closes the dialog");
      expect(window.location.search).to.equal("");
    } finally {
      globalThis.fetch = OriginalFetch;
      history.replaceState({}, "", "/");
    }
  });

  it("leaves the sign-up name empty for a guest without one", async () => {
    let served = false;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => {
        served = true;
        return createMockUser({ name: undefined });
      },
    });
    history.replaceState({}, "", "/?modal=sign-up");
    try {
      const app = await fixture(html`<phg-app></phg-app>`);

      await waitUntil(() => served, "loads the guest");
      await app.updateComplete;
      expect(app.querySelector("#profile-sign-up-name").value).to.equal("");
    } finally {
      globalThis.fetch = OriginalFetch;
      history.replaceState({}, "", "/");
    }
  });
});
