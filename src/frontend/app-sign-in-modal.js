import { html, LitElement } from "lit";
import { renderModal } from "./modal.js";
import { closeAppModal, openAppModal } from "./app-navigation.js";

/** @typedef {import('./app.js').App} App */

class AppSignInModal extends LitElement {
  static get properties() {
    return {
      mode: { type: String },
      prefillName: { type: String, attribute: "prefill-name" },
      prefillEmail: { type: String, attribute: "prefill-email" },
      _emailInvalid: { state: true },
      _nameInvalid: { state: true },
    };
  }

  constructor() {
    super();
    this.mode = "sign-in";
    this.prefillName = "";
    this.prefillEmail = "";
    this._emailInvalid = false;
    this._nameInvalid = false;
  }

  createRenderRoot() {
    return this;
  }

  close() {
    this.dispatchEvent(new CustomEvent("close"));
  }

  switchMode() {
    this.dispatchEvent(
      new CustomEvent("switch-mode", {
        detail: { mode: this.mode === "sign-up" ? "sign-in" : "sign-up" },
      }),
    );
  }

  clearValidation() {
    this._emailInvalid = false;
    this._nameInvalid = false;
  }

  /**
   * @param {HTMLFormElement} form
   * @param {"email" | "name"} name
   */
  _input(form, name) {
    const control = form.elements.namedItem(name);
    return control instanceof HTMLInputElement ? control : undefined;
  }

  /** @param {HTMLInputElement | undefined} input */
  _validateEmail(input) {
    if (input?.value.trim() && input.checkValidity()) return true;
    this._emailInvalid = true;
    input?.focus();
    return false;
  }

  /** @param {HTMLInputElement | undefined} input */
  _validateName(input) {
    if (input?.value.trim()) return true;
    this._nameInvalid = true;
    input?.focus();
    return false;
  }

  /** @param {HTMLFormElement} form */
  submit(form) {
    const emailInput = this._input(form, "email");
    const email = emailInput?.value.trim() ?? "";
    const nameInput = this._input(form, "name");
    const name = nameInput?.value.trim() ?? "";

    this.clearValidation();
    if (this.mode === "sign-up" && !this._validateName(nameInput)) return;
    if (!this._validateEmail(emailInput)) return;

    this.dispatchEvent(
      new CustomEvent("request-sign-in", {
        detail: this.mode === "sign-up" ? { email, name } : { email },
        bubbles: true,
      }),
    );
    this.close();
  }

  renderNameInput() {
    if (this.mode !== "sign-up") return "";
    return html`
      <label for="profile-sign-up-name">Name</label>
      <input
        id="profile-sign-up-name"
        name="name"
        type="text"
        autocomplete="name"
        placeholder="Enter your name"
        maxlength="20"
        ?required=${true}
        aria-invalid=${this._nameInvalid ? "true" : "false"}
        autofocus
        .value=${this.prefillName}
        @input=${() => {
          this.clearValidation();
        }}
        @invalid=${(
          /** @type {Event & { currentTarget: HTMLInputElement }} */ event,
        ) => {
          event.preventDefault();
          this._nameInvalid = true;
          event.currentTarget.focus();
        }}
      />
    `;
  }

  render() {
    const isSignUp = this.mode === "sign-up";
    return renderModal(
      isSignUp ? "Sign up" : "Sign in",
      this.close,
      html`<form
        class="sign-in-content"
        @submit=${(
          /** @type {SubmitEvent & { currentTarget: HTMLFormElement }} */ event,
        ) => {
          event.preventDefault();
          this.submit(event.currentTarget);
        }}
      >
        <p class="sign-in-intro">
          ${
            isSignUp
              ? html`You will receive an email to complete the sign up.`
              : html`You will receive an email to complete the sign in.`
          }
        </p>
        ${this.renderNameInput()}
        <label for="profile-sign-in-email">Email</label>
        <input
          id="profile-sign-in-email"
          name="email"
          type="email"
          autocomplete="email"
          placeholder="you@example.com"
          ?required=${true}
          aria-invalid=${this._emailInvalid ? "true" : "false"}
          ?autofocus=${!isSignUp}
          .value=${this.prefillEmail}
          @input=${() => {
            this.clearValidation();
          }}
          @invalid=${(
            /** @type {Event & { currentTarget: HTMLInputElement }} */ event,
          ) => {
            event.preventDefault();
            this._emailInvalid = true;
            event.currentTarget.focus();
          }}
        />
        <div class="buttons">
          <button
            type="button"
            class="button button--muted"
            @click=${() => {
              this.close();
            }}
          >
            Cancel
          </button>
          <button type="submit" class="button button--action">
            ${isSignUp ? "Send sign-up link" : "Send sign-in link"}
          </button>
        </div>
        <p class="sign-in-switch">
          ${isSignUp ? "Have an account?" : "New?"}
          <button
            type="button"
            class="sign-in-switch-link"
            @click=${() => {
              this.switchMode();
            }}
          >
            ${isSignUp ? "Sign in" : "Sign up"}
          </button>
        </p>
      </form>`,
    );
  }
}

customElements.define("phg-app-sign-in-modal", AppSignInModal);

/**
 * @param {App} app
 */
export function renderProfileSignInModal(app) {
  if (app._modal !== "sign-in") return "";
  return html`<phg-app-sign-in-modal
    mode="sign-in"
    .prefillEmail=${app._signInPrefillEmail}
    @close=${() => {
      closeAppModal(app);
    }}
    @switch-mode=${() => {
      openAppModal(app, "sign-up", { replace: true });
    }}
  ></phg-app-sign-in-modal>`;
}

/**
 * @param {App} app
 */
export function renderProfileSignUpModal(app) {
  if (app._modal !== "sign-up") return "";
  return html`<phg-app-sign-in-modal
    mode="sign-up"
    .prefillName=${app.user?.name ?? ""}
    @close=${() => {
      closeAppModal(app);
    }}
    @switch-mode=${() => {
      openAppModal(app, "sign-in", { replace: true });
    }}
  ></phg-app-sign-in-modal>`;
}
