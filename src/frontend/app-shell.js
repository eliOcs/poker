import { html, LitElement } from "lit";
import { renderAppNavigationDrawer } from "./app-navigation-drawer.js";
import "./navigation-drawer.js";

/** @type {Map<string, import('./app-navigation-drawer.js').DrawerItem>} */
const DRAWER_ITEM_BY_PATH = new Map([
  ["/", "play"],
  ["/mtt", "tournaments"],
  ["/release-notes", "releaseNotes"],
  ["/about", "about"],
]);

/**
 * @param {string} path
 * @param {import('../backend/game-routes.js').UserResponse | undefined} user
 */
function getActiveDrawerItem(path, user) {
  if (user?.id && (path === `/players/${user.id}` || path === "/avatar")) {
    return "account";
  }
  if (path === "/learn" || path.startsWith("/learn/")) return "learn";
  if (path === "/help" || path.startsWith("/help/")) return "help";
  return DRAWER_ITEM_BY_PATH.get(path);
}

export class AppShell extends LitElement {
  static get properties() {
    return {
      user: { type: Object },
      path: { type: String },
      content: { attribute: false },
      navigationRenderer: { attribute: false },
      drawerOpen: { state: true },
    };
  }

  constructor() {
    super();
    /** @type {import('../backend/game-routes.js').UserResponse | undefined} */
    this.user = undefined;
    this.path = "/";
    /** @type {unknown} */
    this.content = "";
    /** @type {((shell: AppShell) => unknown) | undefined} */
    this.navigationRenderer = undefined;
    this.drawerOpen = false;
    /** @type {MediaQueryList | undefined} */
    this._mql = undefined;
    /** @param {MediaQueryListEvent} event */
    this._onMediaChange = (event) => {
      this.drawerOpen = event.matches;
    };
  }

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this._mql = window.matchMedia("(min-width: 800px)");
    this._mql.addEventListener("change", this._onMediaChange);
    this.drawerOpen = this._mql.matches;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._mql?.removeEventListener("change", this._onMediaChange);
  }

  /** @param {import('lit').PropertyValues<AppShell>} changedProperties */
  willUpdate(changedProperties) {
    if (changedProperties.has("path")) this._closeMobileDrawer();
  }

  toggleDrawer() {
    this.drawerOpen = !this.drawerOpen;
  }

  _closeMobileDrawer() {
    if (!this._mql?.matches) this.drawerOpen = false;
  }

  openSettings() {
    this._closeMobileDrawer();
    this.dispatchEvent(new CustomEvent("open-settings", { bubbles: true }));
  }

  openSignIn() {
    this._closeMobileDrawer();
    this.dispatchEvent(new CustomEvent("open-sign-in", { bubbles: true }));
  }

  openSignUp() {
    this._closeMobileDrawer();
    this.dispatchEvent(new CustomEvent("open-sign-up", { bubbles: true }));
  }

  render() {
    const navigation = this.navigationRenderer
      ? this.navigationRenderer(this)
      : renderAppNavigationDrawer(
          this,
          getActiveDrawerItem(this.path, this.user),
        );

    return html`<div class="app-shell-layout">
      ${navigation}
      <main class="app-shell-content">${this.content}</main>
    </div>`;
  }
}

customElements.define("phg-app-shell", AppShell);
